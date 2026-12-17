# MCP servers: the T3 Code contract

Kinbot manages the MCP servers T3 Code gives its agents. It reads and writes T3's own settings and never keeps a copy. This note covers what Kinbot relies on, checked against pingdotgg/t3code main (`packages/contracts/src/agentTools.ts`, `settings.ts`, `provider.ts`, `apps/server/src/mcp/toolkits/environment`) in December 2026.

## Where servers live

- **Global (this machine):** `settings.mcpServers`, keyed by name (`^[a-z][a-z0-9_-]{0,47}$`; `t3-code` and `t3-code-direct` are reserved). Each entry is `{ enabled, transport }`.
  - `transport` is `{ type: "stdio", command, args, env: Variable[] }` or `{ type: "http", url, headers: Variable[], oauth?: { clientId, clientSecret? } }`. The `oauth` client is for servers that don't let a client register itself, such as Google's (#46510). Only Claude and Codex use it.
- **Per project (a Bot is a project):** `settings.projectSettingsOverrides[projectId].mcpServers`. An entry with a `transport` adds a server to the project, or replaces the global one with the same name. `{ enabled }` alone switches a global server on or off for the project (#45175, #45362).
- **Agent sessions:** each session gets the enabled servers next to T3's own `t3-code` server, when it next starts. T3 never edits a provider's own config. Claude, Codex, Grok, OpenCode and the ACP agents (Antigravity, Kiro) get them. ACP agents that can't use URL servers get only the command servers. Nothing syncs back from a provider's own config.

## Reading and writing

| What | How |
|---|---|
| Read | WS `server.getSettings` (and `server.getConfig().settings`). |
| Write global | WS `server.updateSettings { patch: { mcpServers: { [name]: entry \| null } } }`. Each entry replaces one server; `null` removes it. Needs `providers:manage`. |
| Write per project | The same RPC with `patch.projectSettingsOverrides[projectId]`. T3 replaces the project's whole entry, so Kinbot sends back the rest of the entry as it read it. |
| Effective list | WS `tools.list { projectId? \| threadId? }` gives `{ name, summary, definedBy, settingsEnabled, enabled }` for each server. |
| Linked machine | MCP tool `t3_mcp_servers_read { environmentId, projectId? }`, forwarded by the local T3. Reads only: T3 refuses `t3_mcp_server_update` from a linked caller. |

## Secrets are write-only (#38037)

A `Variable` is `{ name, value, sensitive, valueRedacted? }`, and an OAuth `clientSecret` has the same fields. When a `sensitive` value is saved, T3 moves it into its secret store and keeps it out of settings.json. Every answer shows it as `{ value: "", valueRedacted: true }`, and sending that back keeps the stored secret. Secrets are stored under the server's name, so renaming a server means entering its keys again.

Kinbot's gateway adds one more layer. The browser sends a new secret as `{ secret }`, or `{ stored: true }` to keep the one T3 has. Every answer, from this machine or a linked one, shows a secret only as `{ stored }`. On a linked machine, a plain value whose name looks like a credential (auth, token, key…) is also shown as `{ stored }`, unless it only names a variable (`${NAME}`). An OAuth client secret is always treated as a secret, even when it was saved as plain text. The gateway never logs a request body. When a save that carries a secret fails, the gateway shows a fixed message instead of T3's, in case T3's message repeats the secret. Saves go one at a time, because T3 replaces a project's whole entry.

## Sign-in (OAuth)

The sign-in belongs to the agent, not to T3's settings.

- When a Claude or Codex session finds a server that needs a sign-in, it adds a `system_notice` turn item with `mcpSignIn: { server }` to the thread.
- `provider.mcpSignIn.start { threadId, providerThreadId, server }` returns `{ authorizationUrl | null, signedInAt }`. A null URL means the server needs no sign-in any more.
- The user approves the sign-in in a browser. The browser then lands on the agent's callback page, a localhost page on the agent's machine.
- T3 can't send that callback anywhere else. `start` takes no redirect address: Claude Code and Codex choose their own localhost callback, and the authorization request is bound to it and to a PKCE verifier only the agent holds. So the redirect can't land on Kinbot's gateway.
- When the browser is on the agent's machine, the callback page loads and the agent finishes by itself. T3's `complete` checks for that first and then succeeds without reading `callbackUrl`. Kinbot's `POST /api/mcp/sign-in/check` uses this. It calls `complete` with an address that can't be parsed: T3 refuses that before an agent sees it, so a check never disturbs a sign-in. The sign-in dialog asks every few seconds while the sign-in page is open, and closes once the agent is done.
- Anywhere else, such as a phone, the callback page won't load. The user pastes its address into `provider.mcpSignIn.complete { …, callbackUrl }` (Codex's is then fetched by T3 on the agent's machine). This is the fallback, shown first on touch devices.
- T3's errors here (`ProviderMcpSignInError`) never contain the callback URL, codes or tokens.
- Antigravity can't sign servers in from T3 (T3 answers "This agent can't sign MCP servers in from T3 Code."). Claude.ai connectors sign in on claude.ai.

### T3's Labs MCP Gateway (measured 2026-12-17)

Read from the bundle of the T3 nightly installed here (the gateway's contracts and handlers): Kinbot's first guess at this contract was wrong, and every gateway sign-in failed inside T3's schema check before it was traced.

- `mcpGateway.servers {}` → `{ enabled, servers: [{ name, summary, icon?, unavailable?, signIn }] }`. `enabled` is the Labs switch (`mcpGatewayEnabled`, off by default). `signIn` is `signed-in`, `signed-out`, `unreachable` or `no-sign-in`. `unavailable` says why T3 can't sign a server in for the gateway: `labs-off`, `turned-off`, `runs-locally`, `insecure-address`. Kinbot passes on `name`, `signIn` and `unavailable` only.
- `mcpGateway.signIn.start { server }` → `{ authorizationUrl }`; `mcpGateway.signIn.complete { server, callbackUrl }` → `{ signedInAt }`; `mcpGateway.signOut { server, removingFrom? }`. The key is `server`, not `name`: a payload without it never reaches the handler. Kinbot's own routes still take `{ name }`.
- With Labs off, `start` fails with `ProviderMcpSignInError` "Turn on Labs → MCP gateway to sign servers in here.", which Kinbot shows as is. Kinbot still never switches Labs on.
- Sign-in routes (`/api/mcp/gateway/*`, `/api/mcp/sign-in/*`) answer a `ProviderMcpSignInError` with its `detail` (T3 never puts a callback, code or token there), any other T3 failure with "Couldn't start / finish the sign-in to …", and an unexpected error with "Something went wrong with the sign-in. Try again in a moment.", never the save message. The real error is logged with every query value and the pasted callback address taken out.

## Sign in from the phone (issue #72)

T3's sign-in can't come back to a phone (above): the agent picks a `localhost` page on its machine. Over remote access Kinbot is the OAuth client instead (`server/oauth-signin.mts`), so the sign-in returns to the address the person is on. On the computer Kinbot runs on, and for a server Kinbot can't sign in itself, T3's sign-in is used as before.

**On the computer, from Needs you.** The Needs you card (and a server row's Sign in, and Connect) has no chat whose agent could sign in, so it used T3's gateway, which can't sign anything in while Labs is off. There `POST /api/oauth/start { server, onThisComputer: true }` from this computer asks the gateway first: when T3's gateway can sign the server in (Labs on, the server not `unavailable`) the answer is still `409 local` and T3's sign-in is used; otherwise Kinbot signs in itself, back to `http://127.0.0.1:<gateway port>/oauth/callback` (via `this-computer`, "Comes back to this computer"). That address is built from the port the gateway listens on, never from a header, and only a browser on this computer can open it (RFC 8252 loopback redirect). A request from another device never gets it. A chat's notice keeps T3's agent sign-in on the computer, as before.

- **The return address** (`server/oauth-return.mts`). It is the page's own `Host`, accepted only when it is one of the origins this Kinbot is set up on: the Tailscale route (when it is being served), a Tailscale Service, the Cloudflare tunnel, `APP_URL`, `ALLOWED_ORIGINS` (all `https`; the Cloudflare link and `APP_URL` don't count while only the landing page is public). Any other `Host` gets no address and nothing starts (`409 unlisted-address`); `X-Forwarded-Host`, `Forwarded` and `Origin` are never read. No way in set up: `409 no-remote-access`. A request from this computer: `409 local`.
- **The flow.** `POST /api/oauth/start { server }` follows the same discovery as the probe (`discoverOAuth`), registers a client with Dynamic Client Registration using `https://<origin>/oauth/callback` as its only redirect address, and answers the sign-in link: PKCE (S256), a one-use `state`, `resource` (RFC 8707) and the scopes the server named. The link lasts 10 minutes. The authorization server sends the browser to `GET /oauth/callback`, which is public (the `state` is its credential, and the code is useless without the verifier only Kinbot holds), is reached only by the name asked for (else `wrong-address`), trades the code, and gives T3 the token as the server's `Authorization: Bearer …` header, a `sensitive` value T3 keeps in its secret store. The page that answers carries no referrer, a closed CSP and nothing the address said; it says "You're signed in, you can close this tab", or the plain reason it failed. The app's service worker leaves `/oauth/callback` (and a chat app's `/go/…` link) to the gateway: up to 0.8.1 it answered that navigation with the app shell, so the return tab was blank, the code was never traded and nothing reached T3 (Nubank, 2026-12-17). A browser that still runs the old worker gets the new one when the open Kinbot tab reloads after the update.
- **The log.** Every way a sign-in fails or doesn't start writes one line to the gateway's log, `oauth: sign-in to <server> failed: <reason>` (no `iss`, another issuer, `error=<code>`, the browser came back on another address, the token endpoint's HTTP status and OAuth error code, T3 didn't save the token, the address changed, a return Kinbot isn't waiting for). Never a code, state, verifier, token or the address the browser came back on.
- **What Kinbot keeps** (`oauth-signins.json` in the keys' folder, 0600): the client id, endpoints and refresh token, never an access token. A token is traded for a new one 10 minutes before it expires (a check every minute); when the authorization server refuses the refresh token the server is listed as needing a sign-in again (`GET /api/oauth/needs`). A server that wants a Client ID made on its platform, or offers only Client ID Metadata Documents, isn't signed in here: `unsupported`, and the sheet gives way to T3's sign-in. A server on another machine isn't either (`409 other-machine`).
- **What binds a token** (security review). A token is for the address it was obtained for (`resource`): before every delivery, and before every refresh, the server's address in T3 must still be that one (`oauth-deliver.mts` checks again as it writes). When it isn't, or the server is gone, nothing is sent, the record is dropped and the app signs in again as a new server (no registered client is reused). Removing a server (`DELETE /api/mcp/servers/:name`) forgets its sign-in. An answer's `iss` must be the authorization server's issuer (RFC 9207), and must be there when its metadata says `authorization_response_iss_parameter_supported`; otherwise the code is never traded. A `state` is used the moment its code starts to be traded, so a second answer finds nothing, and a flow cancelled meanwhile delivers and keeps nothing. A refresh token the authorization server rotates is written down before the new access token is given to T3, a refresh runs one at a time per server, and a refusal marks only the record it asked about (not a sign-in that finished meanwhile). An access token that ran out with no refresh token to renew it is listed as needing a sign-in.
- **The sheet** (`SignInSheet.tsx`, boards `20 · Phone sign-in`): signing in, connected, couldn't finish (the sign-in went to an address the phone can't open, or the server refused it), link expired, no remote access (a link to Settings › Remote access), done on another device (another sign-in of the same app finished meanwhile), cancelled. Leaving the sheet while the link is good cancels it.
- **Needs you** (`SignInNeeds.tsx`, `lib/kinbot/signInNeeds.ts`): every sign-in notice, in whatever chat, and every server T3's gateway lists as signed out or Kinbot can't renew, is ONE item, "3 apps need you to sign in", with Sign in per app. Needs are per machine and app: another machine's "notion" is a need of its own, which this machine's sign-in doesn't answer (and Kinbot's own sign-in is never offered for it). Derived, never stored: a notice older than the app's last sign-in (`GET /api/oauth/needs` → `signedIn`) is answered, on every device, and the item clears with the last app.
- **Routes:** `GET /api/oauth/return-address`, `POST /api/oauth/start`, `GET`/`DELETE /api/oauth/flows/:id`, `GET /api/oauth/needs`, `GET /oauth/callback`.
- **Executor apps** sign in at Executor's own page (`publicUrl`) and Executor, not Kinbot, builds that sign-in's return address (Kinbot only checks that the link is on Executor's origin): Executor Cloud's is `https://app.executor.sh`, which a phone opens; a self-hosted Executor on `localhost` is the owner's to put behind a public address (`EXECUTOR_PUBLIC_URL`).
- **Not measured against a real phone, a real Tailscale or Cloudflare, or a real provider.** The tests and the fixture run the whole flow against a fake authorization server with the Tailscale name as `Host`, and on this computer against one that answers like Nubank's (`iss` required, no refresh token).

## Connect when adding (OAuth)

Adding an HTTP server that signs in with OAuth shows a **Connect** button in the add dialog (Paste JSON, a Popular remote preset, By hand), instead of leaving the sign-in for the first chat that needs the server.

- **Detection.** `POST /api/mcp/probe { url }` follows the MCP authorization spec (version 2026-07-28, read 2026-12-09), in `server/mcp-oauth-probe.mts`: an unauthenticated `initialize`; a 200 means no sign-in; a 401's `WWW-Authenticate: Bearer resource_metadata="…"` (else `/.well-known/oauth-protected-resource` with the endpoint's path, then at the root) gives the Protected Resource Metadata (RFC 9728, `authorization_servers`); the authorization server's metadata is read in the spec's order (OAuth 2.0 metadata with path insertion, OpenID Connect with path insertion, then path appending; without a path, the first two at the root) and its `issuer` must be the one the address was built from. How the client gets its id: `client_id_metadata_document_supported` (Client ID Metadata Documents), else `registration_endpoint` (Dynamic Client Registration, deprecated in 2026-07-28 but still common), else the person brings a Client ID from the platform (the only case where the dialog shows those fields).
- **What it sends.** No credentials, cookies or redirects followed; 256 KB per answer, 8 s per request, 20 s for the whole probe, at most 3 authorization servers however long the list is. Every request goes to an IP the gateway resolved and checked itself, and connects to that IP (the `Host` header and the TLS server name stay the host's), so a name that answers publicly for the check and privately for the connection (DNS rebinding) is never connected to the private address. The address the person typed may be on this computer or the local network, but never link-local, cloud metadata (`169.254.0.0/16`, `fd00:ec2::254`, `metadata.google.internal`) or `0.0.0.0`/`::`. The sign-in details that address names must be https and public, judged by `shared/ip-address.mts` (one helper, also used by the site-icon fetch: every IPv6 spelling that carries an IPv4 address, `::ffff:x:y`, `::x:y`, `64:ff9b::/96`, `2002::/16`, is judged as that IPv4 address); an address on this computer may only name addresses on this computer. The route refuses requests from other devices (a tunnel, the tailnet), and so do both import routes (`GET /api/mcp/import/sources`, `POST /api/mcp/import`) with a plain 403, "Import works on the computer where Kinbot runs": they read this computer's other apps' files and can copy keys from them. The app shows that message as "Import isn't available here" in the Import tab and in the onboarding step. A status the server answers with is never echoed. Not tested against real TLS: the pinned connection to an https host is plain `node:https` with `servername` set.
- **What T3 allows (measured on the T3 installed here, a nightly build of 2026-12-03, by reading its bundle; the gateway's contract was measured again on 2026-12-17, see "T3's Labs MCP Gateway").** The only sign-in RPCs are `provider.mcpSignIn.start` and `.complete`, which take `{ threadId, providerThreadId, server }`: they need a running Claude or Codex session in a thread, which a server that was just added doesn't have. This build has no `mcpGateway.*` at all and no setting that turns one on. Kinbot's code uses T3's Labs MCP Gateway (`mcpGateway.servers`, `signIn.start`, `signIn.complete`, `signOut`, central and by server name) when T3 answers it: `GET /api/mcp` then carries `gateway.supported`. Kinbot does not try to switch the Gateway on: no setting for it is known, and guessing a key into T3's settings is not safe. So: with the Gateway, **Connect** adds the server, opens the existing sign-in dialog (open the page; finished by itself when the browser is on the T3 machine, the final address pasted otherwise) and shows "Connected"; without it the box says plainly that this T3 can't start a sign-in before a chat uses the server, the button reads **Add now**, and the sign-in appears in the first chat that needs it, as before. Not measured against a T3 that has the Gateway.
- **States** (`OAuthConnect.tsx`): checking (shimmer), needs sign-in (Connect), adding / signing in, Connected, sign-in failed (plain reason, Try again that goes straight to the sign-in), no sign-in needed, wants a key (not OAuth), couldn't reach it (Check again).

## Checking a server before saving

Settings → MCP servers checks a proposed entry with a real, bounded handshake before saving it: `initialize`, `notifications/initialized`, then `tools/list`, followed by cleanup. A disabled server is saved without a handshake. The check runs in a staging copy, so a failed edit never replaces a working saved server.

- **Command:** the command is started with the proposed arguments and environment. Stored secrets are write-only in T3, so Kinbot cannot read their values; a kept `{ stored: true }` is left out of the check. If the check fails, the UI shows the error with **Save anyway**, so an offline or not-yet-running server can still be saved.
- **URL:** the proposed URL and headers are used. `401`/`403` (or OAuth's `-32001`) means the server is reachable but needs a sign-in: the UI says **Needs sign-in** and offers **Save anyway**, since the sign-in itself needs the server saved first. An unreachable URL, a redirect, a non-200 answer or malformed JSON-RPC is a check failure.
- **Where it runs:** the check runs on the machine the gateway is on. A server being edited for another machine is validated but not started from here; the answer says it wasn't checked. The gateway's own credentials (`T3_*`, `KINBOT_*`, `BOT_*`, `VAULT_*`, `CF_ACCESS_*`, `VAPID_*`) are never put in a tested command's environment or expanded from `${...}`.
- **Secrets:** no secret value, stderr line, URL credential or response body is ever put in an answer, an error or a log. The answer only says how many tools were listed and whether the server asked for a sign-in.

The UI runs this staged check when **Verify & save** is pressed for an enabled server (the button reads **Save** for one that stays off) and when **Test** is pressed, which never saves. A failed check or one that needs a sign-in stops the save and leaves **Save anyway** next to the message. The browser calls `POST /api/mcp/verify`; the existing PUT routes stay unverified, so other clients keep working the way they did.

## Status

T3 Code has no RPC for a live connection status. What it exposes is:

- whether a server is on for a project's or thread's sessions (`tools.list`);
- the sign-in notices above, which say a server needs a sign-in.

Kinbot also refreshes every open MCP view on the gateway's `mcp` event, so a change made elsewhere shows at once.

## Older T3 Code

Everything is feature-detected:

- With no `mcpServers` in the settings, Kinbot says this T3 Code can't manage MCP servers.
- With no `tools.list`, the effective list is `null`.
- If a linked machine has no `t3_mcp_servers_read` tool, it reports `supported: false`.
- If T3 has no sign-in RPC, the gateway returns a plain error.

## Gateway routes

| Route | Does |
|---|---|
| `GET /api/mcp` | `{ supported, servers, projects }` for this machine. |
| `PUT` / `DELETE /api/mcp/servers/:name` | Add, replace, switch or remove a global server. |
| `PUT` / `DELETE /api/mcp/projects/:projectId/servers/:name` | Give a Bot its own server, or `{ enabled }` to switch a global one; DELETE goes back to inheriting. |
| `POST /api/mcp/verify` | Staged `initialize` + `tools/list` for `{ name, projectId?, input }`; never saves. |
| `GET /api/mcp/projects/:projectId/effective` | `tools.list` for the Bot. |
| `GET /api/mcp/machines/:environmentId` | A linked machine's servers, read-only. |
| `POST /api/mcp/sign-in/start` / `check` / `complete` | T3's sign-in flow; `check` says whether the agent already finished it. |
