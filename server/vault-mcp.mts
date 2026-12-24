// The Bots' own MCP server ("bot"), served by the gateway at POST /mcp/bot (Streamable HTTP,
// plain JSON responses). Its tools let a Bot use the Vault without ever seeing a password:
// the gateway types the password into the Bot's browser tab itself. New secrets come in through
// T3's own secure card (request_secret, delivery "file"), so asking works in every T3 client;
// vault_save_login then moves the value from T3's file into the Vault.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { unquietAll } from "../shared/prompt-words.mts";
import { OUTSIDE_METHOD, OWN_MEMORY_METHOD } from "./isolation-guard.mts";
import { CONVERSATION_HEADER } from "./t3-tools-relay.mts";
import { CONTACT_FIELDS, repeatedValues, matchesSite, siteDomain, type Vault } from "./vault.mts";
import { mayUse, type VaultGrant } from "./vault-access.mts";

/** Tool arguments as an MCP client sent them; each tool checks the fields it uses. */
type ToolArgs = Record<string, any>;
/** A JSON-RPC message from the wire, before validation. */
type RpcMessage = any;
export interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}
export interface RpcResponse {
  jsonrpc: "2.0";
  id: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}
/** A server-browser tab of a Bot. */
export interface BrowserTab {
  tabId: string;
  url: string;
  title?: string;
}
/** The parts of a Bot the tools use. */
export interface BotRef {
  slug: string;
  workspaceRoot?: string;
  /** The machine the conversation it was found by is on: another machine's environment id, or null for this one. */
  threadEnvironmentId?: string | null;
}
/** The authenticated caller of the tool server: the bot whose own bearer it sent (the shared one is refused, #306). */
export interface McpAuth {
  botSlug: string;
  /** The key of the owner's conversation it says it comes from (own-memory.mts): worth what the gateway kept of it. */
  conversation?: string;
}
/** More tools served alongside the Vault's (the Projects board and memory). */
export interface ExtraTools {
  tools: ReadonlyArray<{ name: string }>;
  instructions?: string;
  call(
    name: string,
    args: ToolArgs,
    context: { botFor: (threadId: unknown) => Promise<BotRef>; auth: McpAuth },
  ): unknown;
}
export interface BotToolsDeps {
  vault: Vault;
  /** (#306) The items each bot may see and use (`vault-access.mts`), and the ones it saves itself. */
  access: {
    itemsFor: (slug: string) => Promise<VaultGrant>;
    add: (slug: string, id: string) => Promise<void>;
    /** (#306) Puts an item the bot saves in its organization, before the item is saved; throws when it can't. */
    place?: (slug: string, id: string) => void;
    /** (#306) Whether the bot's organization holds an item, when it saves a login again over it. */
    holds?: (slug: string, id: string) => boolean;
  };
  /** The bot any of whose conversations `threadId` is (its main one, a chat, a room thread…), else null. */
  findBotByThread: (threadId: string) => Promise<BotRef | null>;
  listTabs: (threadId: string, environmentId?: string | null) => Promise<BrowserTab[]>;
  typeIntoTab: (input: {
    threadId: string;
    tabId: string;
    text: string;
    environmentId?: string | null;
  }) => Promise<unknown>;
  secretsDir?: string | null;
  tokenDir?: string | null;
  /** `botSlug`: the bot it is about, for the audit; the line is words, never where a slug is read from. */
  log?: (line: string, botSlug: string) => void;
  secretFileTtlMs?: number;
  extra?: ExtraTools | null | (() => ExtraTools | null | Promise<ExtraTools | null>);
  /**
   * (stage 2.11) Why this bot may not run this tool now (it is answering a person whose role doesn't allow it), or null. Asked
   * before every call, the Vault's and the extra tools' alike (guest-turn-tools.mts).
   */
  guard?: (name: string, auth: McpAuth, args: Record<string, unknown>) => Promise<string | null>;
  /**
   * Why the bot may not use an MCP server that doesn't go through the gateway now, or null: asked by the hook Claude runs before each
   * call to one (`isolation-guard.mts`), from that conversation.
   */
  outside?: (slug: string, server: string, threadId: string) => Promise<string | null>;
  /**
   * What a conversation of the owner's reads at its start (own-memory.mts), for the key its session shows; null when there is nothing to
   * give, whoever asks and whatever the reason.
   */
  ownMemory?: (slug: string, conversation: string, threadId: string) => Promise<string | null>;
  /**
   * ("Acesso fino") Before a login is used: a login that asks each time waits here for a person's answer for that one use on
   * that one site (vault-asks.mts).
   */
  askUse?: (
    slug: string,
    item: { id: string; title?: string },
    use: "password" | "username" | "secret-file",
    site: string,
    threadId?: string | null,
  ) => Promise<{ asked: false } | { asked: true; refused: string | null }>;
  /** (stage 4) A bot saved an item, for the action log: its id and name, never a value. */
  /** (custom roles) The person a bot saves a login for, or null for the server's owner. Throws when it can't be told: nothing is saved. */
  savingFor?: (auth: McpAuth) => Promise<string | null>;
  saved?: (slug: string, item: { id: string; title?: unknown; domain?: unknown }, updated: boolean) => void;
}

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SECRET_FILE_TTL_MS = 60 * 60 * 1000;
const MAX_SECRET_BYTES = 16 * 1024;

/** What every bot tool's threadId says: the conversation the bot is answering in, whichever of its own that is. */
export const THREAD_ID_HELP =
  "The T3 thread id of the conversation you are answering in (any of your own conversations; `echo $T3CODE_THREAD_ID` prints it). Your main conversation's id is in AGENTS.md.";
const threadIdProp = { type: "string", description: THREAD_ID_HELP };

export const TOOLS = [
  {
    name: "vault_list",
    title: "List Vault items",
    description:
      "List the user's saved logins (id, title, website, username, hints; never passwords) and contact info (name, email, phone, address). Check this first whenever a site needs signing in or a form needs the user's details.",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["login", "contact"], description: "Only this kind of item." },
        search: { type: "string", description: "Filter by site, title, username or name." },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "vault_fill_password",
    title: "Fill a Vault password",
    description:
      "Type a saved login's password into the focused field of this conversation's browser tab (pass this conversation's threadId). First open the site's sign-in page and click into the password field with your browser tools. Only works when the tab is on the login's website or one of its subdomains. Returns only whether it was filled; you never see the password. Take a fresh snapshot afterwards.",
    inputSchema: {
      type: "object",
      properties: {
        loginId: { type: "string", description: "The login's id from vault_list." },
        threadId: threadIdProp,
        tabId: { type: "string", description: "Your browser tab id, if you have more than one open." },
      },
      required: ["loginId", "threadId"],
    },
  },
  {
    name: "vault_fill_username",
    title: "Fill a Vault username",
    description:
      "Type a saved login's username into the focused field of your browser tab (same rules as vault_fill_password). You can also type the username yourself; vault_list shows it.",
    inputSchema: {
      type: "object",
      properties: { loginId: { type: "string" }, threadId: threadIdProp, tabId: { type: "string" } },
      required: ["loginId", "threadId"],
    },
  },
  {
    name: "vault_save_login",
    title: "Save a login to the Vault",
    description:
      'Save a password, API token or key the user gave you to the Vault, so every Bot can use it later. First ask for the secret with T3\'s request_secret tool, delivery "file" (it shows the user a secure card); then pass the file it returns here, without reading it. The file is moved into the Vault and deleted. A login with the same site and username is updated. Returns {saved:true, loginId}.',
    inputSchema: {
      type: "object",
      properties: {
        website: { type: "string", description: "The site or service address, e.g. https://github.com" },
        secretFile: { type: "string", description: "The file request_secret returned." },
        username: {
          type: "string",
          description: "The username or email, if the site has one (ask in chat; it isn't secret).",
        },
        title: { type: "string", description: 'A short name, e.g. "Home Assistant token". Defaults to the site.' },
        hints: { type: "string", description: 'When to use it, e.g. "Long-lived access token for the REST API".' },
        apiToken: {
          type: "boolean",
          description:
            "true for an API token or key you need to read to call an API (vault_secret_file). Leave false for website passwords: those are only ever filled into pages.",
        },
        threadId: threadIdProp,
      },
      required: ["website", "secretFile", "threadId"],
    },
  },
  {
    name: "vault_secret_file",
    title: "Use a Vault API token",
    description:
      'Write a saved API token or key (a login saved with apiToken) to a private file for an API call, e.g. TOKEN="$(cat <file>)" curl -H "Authorization: Bearer $TOKEN" …. Never print it. The file is deleted after an hour; call again whenever you need it. Website passwords can\'t be read; fill them with vault_fill_password.',
    inputSchema: {
      type: "object",
      properties: {
        loginId: { type: "string", description: "The login's id from vault_list." },
        threadId: threadIdProp,
      },
      required: ["loginId", "threadId"],
    },
  },
  {
    name: "vault_save_contact",
    title: "Save contact info to the Vault",
    description:
      "Save the user's contact info (name, email, phone, address) to the Vault after they give it to you in chat, so every Bot can use it for forms. Check vault_list first so you don't save a duplicate.",
    inputSchema: {
      type: "object",
      properties: {
        label: { type: "string", description: 'e.g. "Home" or "Work"' },
        name: { type: "string" },
        email: { type: "string" },
        emails: {
          type: "array",
          maxItems: 20,
          items: { type: "string" },
          description: "Saved email addresses, primary first.",
        },
        phone: { type: "string" },
        phones: {
          type: "array",
          maxItems: 20,
          items: { type: "string" },
          description: "Saved phone numbers, primary first.",
        },
        street: { type: "string" },
        apt: { type: "string" },
        city: { type: "string" },
        state: { type: "string" },
        zip: { type: "string" },
        country: { type: "string" },
        kind: { type: "string", enum: ["home", "work", "other"] },
        hints: { type: "string", description: "When to use it." },
        threadId: threadIdProp,
      },
      required: ["threadId"],
    },
  },
];

const ALLOW_HINT = "The user picks the Vault items you may use in your Access tab.";
const NOT_YOURS = `That Vault item isn't one you may use. ${ALLOW_HINT}`;
/** Every failure to save a login, the owner's login for that site being there included (#306): the same words. */
const SAVE_FAILED =
  "Couldn't save that login. Ask the user to save it in Settings › Vault and let you use it in your Access tab.";

function toolError(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}
function toolJson(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

/**
 * @param deps.vault          the store from createVault
 * @param deps.findBotByThread (threadId) => Promise<bot|null>
 * @param deps.listTabs       (threadId) => Promise<[{tabId, url, title}]> (server-browser tabs)
 * @param deps.typeIntoTab    ({threadId, tabId, text}) => Promise<void>
 * @param deps.secretsDir     where T3's request_secret (delivery "file") writes values; vault_save_login only reads from here
 * @param deps.tokenDir       private directory for vault_secret_file's files, emptied on start
 * @param deps.log            (line) => void, never given secrets
 */
/**
 * `extra` adds more tools to the same server (the Projects board): { tools, call(name, args, { botFor }) },
 * or a function returning that or null, asked on every request, so a switched-off feature's tools are neither listed nor callable.
 */
export function createBotTools({
  saved: noteSaved = () => {},
  savingFor = async () => null,
  vault,
  access,
  findBotByThread,
  listTabs,
  typeIntoTab,
  secretsDir,
  tokenDir,
  log = () => {},
  secretFileTtlMs = SECRET_FILE_TTL_MS,
  extra: extraTools = null,
  guard,
  outside,
  ownMemory,
  askUse = async () => ({ asked: false }),
}: BotToolsDeps) {
  /** The token files on disk now, by the login they are of. */
  const written = new Map<string, Set<string>>();
  // Files from an earlier run have no timer left to delete them.
  const ready = tokenDir
    ? fs
        .rm(tokenDir, { recursive: true, force: true })
        .then(() => fs.mkdir(tokenDir, { recursive: true, mode: 0o700 }))
        .catch(() => {})
    : Promise.resolve();

  /** The value of a file T3 wrote for request_secret; anything outside secretsDir is refused. */
  async function readT3Secret(file: unknown) {
    if (!secretsDir) throw new Error("Saving secrets isn't set up on this server.");
    let real: string, root: string;
    try {
      [real, root] = await Promise.all([fs.realpath(String(file ?? "")), fs.realpath(secretsDir)]);
    } catch {
      throw new Error(
        'That secret file doesn\'t exist. It may have expired (T3 deletes them after 24 hours); ask the user again with request_secret, delivery "file".',
      );
    }
    if (path.dirname(real) !== root) throw new Error("secretFile must be the file request_secret returned.");
    try {
      const st = await fs.stat(real);
      if (!st.isFile() || st.size > MAX_SECRET_BYTES) throw new Error("That isn't a secret file from request_secret.");
      const value = (await fs.readFile(real, "utf8")).replace(/\r?\n$/, "");
      if (!value) throw new Error("That secret file is empty.");
      return { value, path: real };
    } catch (error) {
      await fs.rm(real, { force: true }).catch(() => {}); // T3's file, read or not: it doesn't wait 24 hours
      throw error;
    }
  }

  async function botFor(threadId: unknown, auth: McpAuth): Promise<BotRef> {
    if (typeof threadId !== "string" || !threadId)
      throw new Error(
        "threadId is required: pass the id of the conversation you are answering in ($T3CODE_THREAD_ID).",
      );
    const bot = await findBotByThread(threadId);
    if (!bot)
      throw new Error(
        "That threadId isn't one of your conversations. Pass the id of the conversation you are answering in ($T3CODE_THREAD_ID).",
      );
    if (bot.slug !== auth.botSlug)
      throw new Error("That threadId belongs to another Bot. Pass your own conversation's id ($T3CODE_THREAD_ID).");
    return bot;
  }

  /** (#306) Where a new item of the bot's goes, before it is saved. */
  const placeFor = (slug: string) => (ids: readonly string[]) => {
    for (const id of ids) access.place?.(slug, id);
  };

  /**
   * An item the bot just made is on its list, or it isn't kept: one more try, then it is taken out of the Vault again, so the bot is
   * never told it saved something it can't use.
   */
  async function keepFor(slug: string, id: string) {
    try {
      await access.add(slug, id).catch(() => access.add(slug, id));
    } catch (error) {
      await vault
        .remove(id)
        .catch((removeError: unknown) =>
          log(
            `vault: couldn't take item ${id} out again for bot ${slug}: ${(removeError as Error)?.message ?? removeError}`,
            slug,
          ),
        );
      throw error;
    }
  }

  /** The login a bot asked for by id, when it may use it; an item off its list is refused before it is opened. */
  async function loginFor(args: ToolArgs, auth: McpAuth) {
    if (typeof args.loginId !== "string") return null;
    if (!mayUse(await access.itemsFor(auth.botSlug), args.loginId)) throw new Error(NOT_YOURS);
    return vault.get(args.loginId, { reveal: true });
  }

  async function fill(args: ToolArgs, field: "password" | "username", auth: McpAuth): Promise<ToolResult> {
    const bot = await botFor(args.threadId, auth);
    const login = await loginFor(args, auth);
    if (!login || login.type !== "login") return toolError("No login with that id. Check vault_list.");
    let value = field === "password" ? login.password : login.username;
    if (!value) return toolError(`That login has no saved ${field}.`);
    const websites = repeatedValues(login, "website");
    const domain = websites.map(siteDomain).filter(Boolean).join(", ");
    if (!domain)
      return toolError(
        "That login has no website saved, so it can't be filled anywhere. Ask the user to add the website in Settings › Vault.",
      );

    const environmentId = bot.threadEnvironmentId;
    const tabs = await listTabs(args.threadId, environmentId);
    let tab;
    if (args.tabId) {
      tab = tabs.find((t) => t.tabId === args.tabId);
      if (!tab)
        return toolError("That tab isn't open in your browser. Open the sign-in page with your browser tools first.");
    } else if (tabs.length === 1) {
      tab = tabs[0];
    } else if (tabs.length === 0) {
      return toolError(
        "You have no browser tab open in this conversation. Open the site's sign-in page with your browser tools first, and pass the threadId of the conversation that has the tab ($T3CODE_THREAD_ID).",
      );
    } else {
      const onSite = tabs.filter((t) => websites.some((site) => matchesSite(t.url, site)));
      if (onSite.length !== 1)
        return toolError(
          `You have several tabs open; pass tabId. Tabs: ${tabs.map((t) => `${t.tabId} (${hostOf(t.url)})`).join(", ")}`,
        );
      tab = onSite[0];
    }
    if (!websites.some((site) => matchesSite(tab.url, site))) {
      log(
        `vault: refused ${field} fill for login ${login.id} on ${hostOf(tab.url)} (saved for ${domain}), bot ${bot.slug}`,
        bot.slug,
      );
      return toolError(
        `Refused: your tab is on ${hostOf(tab.url) || "an unknown page"}, but this login is saved for ${domain} (and its subdomains). ` +
          `A lookalike site could take the password. If this really is the same service, ask the user (question tool) to confirm and add this site to the login in Settings › Vault, or to sign in themselves with Take over.`,
      );
    }
    const asked = await askUse(
      auth.botSlug,
      { id: login.id, title: login.title },
      field,
      hostOf(tab.url),
      args.threadId as string,
    );
    if (asked.asked) {
      if (asked.refused) return toolError(asked.refused);
      // The person took their time: the page, the login and the bot's right to it are read again, and it must be the same site.
      const still = await loginFor(args, auth);
      const now = (await listTabs(args.threadId, environmentId)).find((t) => t.tabId === tab.tabId);
      const sites = still ? repeatedValues(still, "website") : [];
      if (!now || hostOf(now.url) !== hostOf(tab.url) || !sites.some((site) => matchesSite(now.url, site)))
        return toolError(
          "The page changed while you waited for the approval, so nothing was typed. Open the sign-in page again and ask once more.",
        );
      // Changed meanwhile: the old one is never typed.
      value = field === "password" ? still?.password : still?.username;
      if (!value) return toolError(`That login has no saved ${field} any more. Nothing was typed.`);
    }
    await typeIntoTab({ threadId: args.threadId, tabId: tab.tabId, text: value, environmentId });
    log(`vault: filled ${field} for login ${login.id} on ${hostOf(tab.url)}, bot ${bot.slug}`, bot.slug);
    return toolJson({
      filled: true,
      field,
      site: siteDomain(websites.find((site) => matchesSite(tab.url, site))),
      tabId: tab.tabId,
    });
  }

  async function callTool(name: string, args: ToolArgs, auth: McpAuth): Promise<ToolResult> {
    try {
      switch (name) {
        case "vault_list": {
          const grant = await access.itemsFor(auth.botSlug);
          const all = (await vault.list()).filter((item) => mayUse(grant, item.id));
          const q = String(args.search ?? "")
            .trim()
            .toLowerCase();
          const items = all
            .filter((i) => !args.type || i.type === args.type)
            .filter((i) => !q || JSON.stringify(i).toLowerCase().includes(q))
            .map((i) =>
              i.type === "login"
                ? {
                    id: i.id,
                    type: "login",
                    title: i.title,
                    website: i.website,
                    websites: repeatedValues(i, "website"),
                    fillsOn:
                      repeatedValues(i, "website")
                        .map(siteDomain)
                        .filter(Boolean)
                        .map((domain) => `${domain} and its subdomains`)
                        .join(", ") || null,
                    username: i.username ?? "",
                    hasPassword: i.hasPassword,
                    apiToken: i.botCanRead === true,
                    hints: i.hints ?? "",
                  }
                : (({ createdAt: _c, updatedAt: _u, ...c }) => c)(i),
            );
          return toolJson({
            items,
            note: items.length
              ? "Passwords are never shown. Fill them with vault_fill_password; read API tokens with vault_secret_file."
              : `Nothing saved that you may use. Ask the user with request_secret (delivery "file"), then vault_save_login. ${ALLOW_HINT}`,
          });
        }
        case "vault_fill_password":
          return await fill(args, "password", auth);
        case "vault_fill_username":
          return await fill(args, "username", auth);
        case "vault_save_login": {
          const bot = await botFor(args.threadId, auth);
          const secret = await readT3Secret(args.secretFile);
          // The value is in the Vault now, or it never will be from this file: it goes on every path.
          try {
            const website = String(args.website ?? "").trim();
            if (!siteDomain(website)) return toolError("website must be a site address like https://example.com");
            const input: {
              website: string;
              username: string;
              password: string;
              botCanRead: boolean;
              title?: string;
              hints?: string;
            } = {
              website,
              username: String(args.username ?? "").trim(),
              password: secret.value,
              botCanRead: args.apiToken === true,
            };
            if (args.title) input.title = String(args.title);
            if (args.hints) input.hints = String(args.hints);
            let saved: Awaited<ReturnType<Vault["saveLogin"]>>;
            try {
              const grant = await access.itemsFor(auth.botSlug);
              // A login for the same site and user that isn't on the bot's list is the owner's: never overwritten by this bot,
              // and the answer is the one any failure gets, so it doesn't tell the bot that login is there.
              // (#306) Placed in its organization before it is saved: no other organization's bot sees it in between.
              saved = await vault.saveLogin(input, {
                mayUpdate: (id) => mayUse(grant, id) && (access.holds?.(auth.botSlug, id) ?? true),
                place: placeFor(auth.botSlug),
                by: (await savingFor(auth)) ?? undefined,
              });
              if (!saved.updated) await keepFor(auth.botSlug, saved.item.id);
              noteSaved(auth.botSlug, saved.item, saved.updated);
            } catch (error) {
              log(`vault: didn't save a login for bot ${bot.slug}: ${(error as Error)?.message ?? error}`, bot.slug);
              return toolError(SAVE_FAILED);
            }
            const { item, updated } = saved;
            log(
              `vault: ${updated ? "updated" : "saved"} login ${item.id} for ${item.domain}${item.botCanRead ? " (api token)" : ""}, bot ${bot.slug}`,
              bot.slug,
            );
            return toolJson({
              saved: true,
              updated,
              loginId: item.id,
              site: item.domain,
              title: item.title,
              apiToken: item.botCanRead === true,
            });
          } finally {
            await fs.rm(secret.path, { force: true }).catch(() => {});
          }
        }
        case "vault_secret_file": {
          const bot = await botFor(args.threadId, auth);
          const login = await loginFor(args, auth);
          if (!login || login.type !== "login") return toolError("No login with that id. Check vault_list.");
          if (login.botCanRead !== true)
            return toolError(
              "That's a website password, which Bots never read. Fill it into the sign-in page with vault_fill_password. If it's really an API token, ask the user to turn on \"Bots can read this\" for it in Settings › Vault.",
            );
          if (!login.password) return toolError("That login has no saved token.");
          if (!tokenDir) return toolError("Reading tokens isn't set up on this server.");
          let token = login.password;
          const asked = await askUse(
            auth.botSlug,
            { id: login.id, title: login.title },
            "secret-file",
            siteDomain(login.website) || "",
          );
          if (asked.asked) {
            if (asked.refused) return toolError(asked.refused);
            // Access taken away while the person decided counts.
            const still = await loginFor(args, auth);
            if (still?.botCanRead !== true || !still.password) return toolError("That login can't be read any more.");
            token = still.password;
          }
          await ready;
          const file = path.join(tokenDir, randomBytes(16).toString("hex"));
          const files = written.get(login.id) ?? new Set();
          written.set(login.id, files.add(file));
          await fs.writeFile(file, token, { mode: 0o600, flag: "wx" });
          setTimeout(() => {
            files.delete(file);
            void fs.rm(file, { force: true }).catch(() => {});
          }, secretFileTtlMs).unref?.();
          log(`vault: wrote token file for login ${login.id}, bot ${bot.slug}`, bot.slug);
          return toolJson({
            file,
            site: siteDomain(login.website),
            expiresInMinutes: Math.round(secretFileTtlMs / 60000),
          });
        }
        case "vault_save_contact": {
          const bot = await botFor(args.threadId, auth);
          const fields = Object.fromEntries(
            CONTACT_FIELDS.filter(
              (f) =>
                f !== "title" &&
                ((typeof args[f] === "string" && args[f].trim()) || ((f === "emails" || f === "phones") && f in args)),
            ).map((f) => [f, args[f]]),
          );
          if (
            !fields.name &&
            !fields.email &&
            !fields.phone &&
            !fields.emails?.length &&
            !fields.phones?.length &&
            !fields.street
          )
            return toolError("Give at least a name, email, phone or street.");
          const item = await vault.create({ ...fields, type: "contact" }, { place: placeFor(auth.botSlug) });
          await keepFor(auth.botSlug, item.id);
          noteSaved(auth.botSlug, item, false);
          log(`vault: saved contact ${item.id}, bot ${bot.slug}`, bot.slug);
          return toolJson({ saved: true, contactId: item.id, title: item.title });
        }
        default:
          return toolError(`Unknown tool ${name}`);
      }
    } catch (e) {
      // Errors from here never contain secrets: vault errors are generic and fill errors are ours.
      return toolError(String((e as { message?: unknown } | null | undefined)?.message ?? e));
    }
  }

  /** One JSON-RPC message → response object, or null for notifications. */
  async function handleRpc(sent: RpcMessage, auth: McpAuth): Promise<RpcResponse | null> {
    const msg = unquietAll(sent); // What a bot copied from its prompt goes out without the marks
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return { jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid request" } };
    }
    const isNotification = !("id" in msg);
    const reply = (result: unknown): RpcResponse | null =>
      isNotification ? null : { jsonrpc: "2.0", id: msg.id, result };
    const extra = typeof extraTools === "function" ? await extraTools() : extraTools;
    switch (msg.method) {
      case "initialize": {
        const asked = msg.params?.protocolVersion;
        return reply({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "bot", title: "Bot", version: "0.1.0" },
          instructions:
            "The user's Vault: saved logins, API tokens and contact info. You never see website passwords; fill them into your browser tab with vault_fill_password. To save a new one, ask with T3's request_secret (delivery \"file\"), then vault_save_login." +
            (extra?.instructions ? ` ${extra.instructions}` : ""),
        });
      }
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: [...TOOLS, ...(extra?.tools ?? [])] });
      case "tools/call": {
        const name = msg.params?.name;
        const known = extra?.tools.some((t) => t.name === name) || TOOLS.some((t) => t.name === name);
        const refused = known && guard ? await guard(String(name), auth, msg.params?.arguments ?? {}) : null;
        if (refused) {
          log(`${auth.botSlug}: ${String(name)} refused in a person's turn`, auth.botSlug);
          return reply(toolError(refused));
        }
        if (extra?.tools.some((t) => t.name === name)) {
          return reply(
            await extra.call(name, msg.params?.arguments ?? {}, { botFor: (threadId) => botFor(threadId, auth), auth }),
          );
        }
        if (!TOOLS.some((t) => t.name === name))
          return isNotification
            ? null
            : { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `Unknown tool: ${name}` } };
        return reply(await callTool(name, msg.params?.arguments ?? {}, auth));
      }
      case OWN_MEMORY_METHOD: {
        const { conversation, threadId } = msg.params ?? {};
        const text = await ownMemory?.(auth.botSlug, String(conversation ?? ""), String(threadId ?? "")).catch(
          () => null,
        );
        return reply({ text: text ?? null });
      }
      case OUTSIDE_METHOD: {
        if (!outside) return reply({ refused: "Kinbot can't check this tool here." });
        const server = String(msg.params?.server ?? "");
        const refused = await outside(auth.botSlug, server, String(msg.params?.threadId ?? "")).catch(
          () => "Kinbot couldn't check whose message you are answering. Try again in a few seconds.",
        );
        if (refused) log(`${auth.botSlug}: an MCP server refused in a person's turn`, auth.botSlug);
        return reply({ refused });
      }
      default:
        if (isNotification || msg.method.startsWith("notifications/")) return null;
        return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    }
  }

  /** `ready` settles once tokenDir has been emptied and re-created; await it before removing tokenDir's parent. */
  /** Takes away the token files written for this login: from now on each one asks first ("Acesso fino"). */
  async function dropTokens(loginId: string) {
    const files = [...(written.get(loginId) ?? [])];
    written.delete(loginId);
    await Promise.all(files.map((file) => fs.rm(file, { force: true })));
  }

  return { callTool, handleRpc, ready, dropTokens };
}
export type BotTools = ReturnType<typeof createBotTools>;

/** The audit row of a line `log` was given. Whose it is comes with the line, never from its words. */
export function toolAudit(line: string, botSlug: string) {
  const [, action, target] = /^\S+:\s+(\S+)\s*(.*)$/.exec(line) ?? [];
  return { botSlug, action: action ?? "mcp.tool", target: target || null, status: "ok" as const };
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** Constant-time bearer check. */
export function bearerMatches(header: unknown, expected: string | null | undefined) {
  const m = /^Bearer\s+(.+)$/i.exec(String(header ?? ""));
  if (!m || !expected) return false;
  const a = Buffer.from(m[1].trim());
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * HTTP handler for /mcp/bot. Only local processes with the bearer may call it; requests that came
 * through the Cloudflare tunnel (which also arrive from 127.0.0.1) carry forwarding headers and are refused.
 */
export async function handleMcpHttp(
  req: IncomingMessage,
  res: ServerResponse,
  {
    tools,
    resolveAuth,
    readBody,
    retired,
  }: {
    tools: Pick<BotTools, "handleRpc">;
    resolveAuth: (token: string) => Promise<McpAuth | null>;
    readBody: (req: IncomingMessage, limit: number) => Promise<unknown>;
    /** the sentence for a key Kinbot replaced, else null. */ retired?: (token: string) => string | null;
  },
) {
  const sendJson = (status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
    res.end(body === undefined ? "" : JSON.stringify(body));
  };
  const viaTunnel =
    req.headers["cf-ray"] ||
    req.headers["cf-connecting-ip"] ||
    req.headers["x-forwarded-for"] ||
    req.headers["cf-access-jwt-assertion"];
  const remote = req.socket.remoteAddress ?? "";
  const local = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
  if (viaTunnel || !local) return sendJson(403, { error: "The Bot tool server only accepts local requests." });
  const raw = /^Bearer\s+(.+)$/iu.exec(String(req.headers.authorization ?? ""))?.[1]?.trim();
  const known = raw ? await resolveAuth(raw).catch(() => null) : null;
  const conversation = req.headers[CONVERSATION_HEADER];
  const auth = known && typeof conversation === "string" && conversation ? { ...known, conversation } : known;
  if (!auth)
    return sendJson(401, { error: (raw && retired?.(raw)) || "unauthorized" }, { "www-authenticate": "Bearer" }); // a replaced key says so
  if (req.method !== "POST") return sendJson(405, { error: "Method not allowed" }, { allow: "POST" });

  let body: RpcMessage;
  try {
    body = await readBody(req, 1 << 20);
  } catch {
    return sendJson(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  const batch = Array.isArray(body);
  const responses = (
    await Promise.all((batch ? body : [body]).map((m: RpcMessage) => tools.handleRpc(m, auth)))
  ).filter(Boolean);
  if (responses.length === 0) return sendJson(202, undefined);
  if (res.destroyed) return;
  return sendJson(200, batch ? responses : responses[0]);
}
