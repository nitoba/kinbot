// "Acesso fino" (DESIGN.md, 2026-12-21): what a bot may do in each app, tool by tool. Pure rules shared by the gateway, which
// enforces them, and the page, which draws them. An app a bot had before this existed stays as it was ("unchanged") until the
// owner picks a level; everything else starts at "write", where the tools that send, pay or delete ask first, and so does one nobody can tell apart. A tool that
// appears after the owner last decided starts at "no".

export type AppLevel = "none" | "read" | "write" | "custom";
export const APP_LEVELS: readonly AppLevel[] = ["none", "read", "write", "custom"];
export type ToolLevel = "no" | "ask" | "yes";
export type ToolKind = "read" | "write";
/** "unclear": nothing says what it does, or it does whatever it is given (SQL, a program). */
export type ToolMark = "sends" | "pays" | "deletes" | "unclear";
export type ToolClass = { kind: ToolKind; marks: ToolMark[] };

/** A tool as the server that has it describes it. */
export type ToolFacts = {
  name: string;
  title?: string;
  description?: string;
  readOnly?: boolean;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; [key: string]: unknown };
};

/** What the owner last saw of a tool: a tool that grew since (now writes, now sends) is new again. */
export type KnownTool = { sig: string; title?: string; description?: string };
export type AppSetting = {
  level: AppLevel;
  /** Only read at "custom". */
  tools?: Record<string, ToolLevel>;
  known: Record<string, KnownTool>;
  /** Written by Kinbot when an app was first seen, not picked by anyone. */
  auto?: boolean;
  setAt: string;
};

const words = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/(\d)([A-Za-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const set = (list: string) => new Set(list.split(" "));
const SENDS = set(
  "send sends sent sendmessage sendemail publish publishes post reply replies forward share shares invite invites notify tweet dispatch submit broadcast enviar envia envie publicar responder encaminhar compartilhar convidar",
);
const PAYS = set(
  "pay pays payment payments transfer transfers charge refund refunds purchase buy sell checkout withdraw deposit payout payouts pix wire wires donate donates donation tip remit settle bid pagar paga pague transferir transferencia comprar cobrar doar",
);
const DELETES = set(
  "delete deletes remove removes destroy purge erase trash wipe drop cancel revoke unsubscribe clear truncate discard uninstall rid apagar apaga excluir remover cancelar",
);
/** Changes that say what they do and neither send, pay nor delete. */
const CHANGES = set(
  "create update add set put patch write insert upload move rename edit modify mark star archive unarchive copy enable disable start stop close reopen merge reset import export restore draft save replace register book schedule lock unlock pin unpin follow unfollow generate sync deploy install connect disconnect link unlink comment react join leave mute block upsert duplicate clone complete resolve issue subscribe toggle append restart switch turn activate deactivate assign confirm accept decline criar atualizar alterar editar salvar gravar mover adicionar definir",
);
/** Words of a tool that may do anything at all: what it does is in what it is given. */
const ANYTHING = set(
  "run execute exec trigger query sql approve reject apply void finalize grant change rotate sign push kick ban retry rerun process convert transform empty flush kill terminate shutdown swap command commands shell bash script eval code graphql request http webhook",
);
/** Words that may be the thing read as well as the action: after a leading "get" or "list" they are the thing ("get_post"). */
const THINGS = set(
  "post reply replies share shares invite invites tweet payment payments transfer transfers charge refund refunds purchase checkout deposit payout payouts pix donation tip bid transferencia trash draft comment issue star mark link copy book schedule lock run trigger import export archive block sign process query branch release change register follow merge script code command commands request webhook",
);
/** Of those, the ones that are never the action by themselves: a tool that says it reads isn't doubted for them. */
const NOUNS = set("payment payments transfers refunds payout payouts shares replies donation transferencia");
/** What a tool that only reads starts with. "status" says it only when it is the whole of it. */
const READS = set(
  "get gets list lists search searches read reads find finds fetch describe show view count lookup inspect retrieve check download listar buscar ler consultar obter",
);
const LEADS = set("get gets list lists fetch search retrieve listar buscar obter");
/** One tool doing two things ("read_and_forward", "get_or_create"). */
const JOINS = set("and or then");
/** Things that are sent by being what the tool does ("email_customer"), or by being made ("create_message"). */
const SENT = set("email mail message sms text dm comment");
const MESSAGES = set(
  "email emails mail mails message messages sms dm dms chat comment comments reply replies invite invites invitation invitations notification notifications mensagem mensagens comentario convite",
);
const MAKES = set("create add insert put new make compose write append schedule upsert criar adicionar escrever");
/** What a change of these does beyond itself: people are told, money moves, or somebody gets in. */
const TELLS = set(
  "campaign campaigns newsletter newsletters event events meeting meetings webinar forwarding evento eventos",
);
const MONEY = set("money funds dinheiro");
const LETS_IN = set(
  "permission permissions collaborator collaborators acl access role roles member members owner owners ownership delegate delegates guest guests permissao permissoes",
);
/** "check" ticks a thing off as often as it looks at it: it only reads what can only be looked at. */
const LOOKED_AT = set(
  "status balance availability health existence exists eligibility permission permissions limits quota spelling grammar",
);
/** "list" puts these up for sale as often as it lists them. */
const LISTED = set("item product property house car nft token asset offer sale");

/** Strong words stuck to another one ("deleteall", "bulksend"), but for the words that only look so. */
const GLUED = ["delete", "remove", "destroy", "purge", "erase", "wipe", "send", "publish", "transfer", "refund", "pay"];
const NOT_GLUED = set(
  "payload payloads payroll payee payer payable paypal paid sender senders sendgrid removed removal deleted publisher publishers published transferred refunded undeleted",
);
function plainWord(word: string): string {
  if (NOT_GLUED.has(word) || PAYS.has(word) || SENDS.has(word) || DELETES.has(word)) return word;
  return GLUED.find((strong) => word.startsWith(strong) || word.endsWith(strong)) ?? word;
}
const wordsOf = (text: string) => words(text).map(plainWord);

const isWriteWord = (word: string) =>
  SENDS.has(word) || PAYS.has(word) || DELETES.has(word) || CHANGES.has(word) || ANYTHING.has(word);
/** The first word of a description, as it is or without its third person ("Sends", "Deletes"). */
const verbOf = (text: string) => {
  const first = wordsOf(text)[0] ?? "";
  return isWriteWord(first) || !first.endsWith("s") ? first : plainWord(first.slice(0, -1));
};

const partsOf = (name: string) => name.split(/[./:]+/).map(wordsOf);
/** The first word of what a tool does: of its name's last part. */
const leadOf = (name: string) => partsOf(name).findLast((part) => part.length > 0)?.[0] ?? "";

/**
 * Whether a name says the tool only reads: what it does (its last part, "messages.list") starts with a reading word, and nothing
 * in it could send, pay, delete or write. "list" anywhere else is a thing ("invite_to_list", "trash_list").
 */
function readsByName(name: string): boolean {
  const parts = partsOf(name);
  const last = parts.findLast((part) => part.length > 0) ?? [];
  const lead = last[0] ?? "";
  if (lead === "status" && last.length === 1) return !parts.flat().some(isWriteWord);
  if (!READS.has(lead)) return false;
  const rest = [...parts.slice(0, -1).flat(), ...last.slice(1)];
  if (rest.some((word) => JOINS.has(word))) return false;
  if (lead === "check" && !(last.length > 1 && LOOKED_AT.has(last.at(-1)!))) return false;
  if ((lead === "list" || lead === "lists") && last.length > 1 && last.slice(1).some((word) => LISTED.has(word)))
    return false;
  return !rest.some((word) => isWriteWord(word) && !(LEADS.has(lead) && THINGS.has(word)));
}

/** Whether a name has a word that can only be the action, or starts with one that may be ("post_message"). */
function writesByName(name: string): boolean {
  const parts = partsOf(name);
  const lead = leadOf(name);
  if (isWriteWord(lead) && !NOUNS.has(lead)) return true;
  return parts.flat().some((word) => isWriteWord(word) && !THINGS.has(word));
}

/** Reading or writing, and whether it sends, pays or deletes. When in doubt: writing, and asking. */
export function classifyTool(facts: ToolFacts): ToolClass {
  const name = partsOf(facts.name).flat();
  const verb = verbOf(facts.description ?? "");
  const about = wordsOf((facts.description ?? "").slice(0, 200)).slice(0, 6);
  const hints = facts.annotations;
  const byName = readsByName(facts.name);
  const saysWrite = hints?.readOnlyHint === false || hints?.destructiveHint === true || facts.readOnly === false;
  const saysRead = !saysWrite && (hints?.readOnlyHint === true || facts.readOnly === true);
  // A server that says a tool reads is believed unless the tool's own name says otherwise; with nothing said, its name and the
  // first word of its description must both allow it.
  const reads = saysRead
    ? byName || !writesByName(facts.name)
    : !saysWrite && byName && !(isWriteWord(verb) && !NOUNS.has(verb));
  if (reads) return { kind: "read", marks: [] };
  const marks: ToolMark[] = [];
  // The things in a name that reads ("get_post") aren't what it does.
  const has = (list: ReadonlySet<string>) => (!byName && name.some((word) => list.has(word))) || list.has(verb);
  /** Making a message is sending it: nothing here says it stays a draft, unless it says so. */
  const makesMessage = (list: readonly string[]) =>
    list.some((word) => MAKES.has(word)) &&
    list.some((word) => MESSAGES.has(word)) &&
    !list.some((word) => word === "draft" || word === "drafts" || word === "rascunho");
  if (
    has(SENDS) ||
    (!byName && SENT.has(leadOf(facts.name))) ||
    makesMessage(name) ||
    has(TELLS) ||
    (MAKES.has(verb) && makesMessage([verb, ...about]))
  )
    marks.push("sends");
  if (has(PAYS) || has(MONEY)) marks.push("pays");
  if (has(DELETES) || hints?.destructiveHint === true) marks.push("deletes");
  // What runs whatever it is given, or says nothing this list knows, can't be told apart from what sends or deletes.
  if (!marks.length && (has(ANYTHING) || has(LETS_IN) || !has(CHANGES))) marks.push("unclear");
  return { kind: "write", marks };
}

export const signature = ({ kind, marks }: ToolClass) =>
  kind === "read" ? "r" : marks.length ? `w:${[...marks].toSorted().join(",")}` : "w";

/** Whether a tool is still no more than what was decided about: reading what wrote is less, a new mark is more. */
export function covered(seen: string, now: ToolClass): boolean {
  if (now.kind === "read") return true;
  if (seen === "r") return false;
  const had = seen.slice(2).split(",");
  return now.marks.every((mark) => had.includes(mark));
}

/** The level a preset gives a tool. */
export function presetLevel(level: Exclude<AppLevel, "custom">, tool: ToolClass): ToolLevel {
  if (level === "none") return "no";
  if (tool.kind === "read") return "yes";
  if (level === "read") return "no";
  return tool.marks.length ? "ask" : "yes";
}

/** "open": as before this existed, nothing of ours in the way. */
export type AppState = AppSetting | "unchanged";

export function toolState(state: AppState, name: string, tool: ToolClass): { level: ToolLevel; isNew: boolean } {
  if (state === "unchanged") return { level: "yes", isNew: false };
  const known = Object.hasOwn(state.known, name) ? state.known[name] : undefined;
  if (!known || !covered(known.sig, tool)) return { level: "no", isNew: true };
  if (state.level !== "custom") return { level: presetLevel(state.level, tool), isNew: false };
  const own = state.tools && Object.hasOwn(state.tools, name) ? state.tools[name] : "no";
  return { level: own ?? "no", isNew: false };
}

const RANK: Record<ToolLevel, number> = { no: 0, ask: 1, yes: 2 };
/** Whether `after` lets the bot do more than `before` with any tool: what only the server's owner may do. */
export function loosens(before: AppState, after: AppState, tools: readonly ToolFacts[]): boolean {
  if (after === "unchanged") return before !== "unchanged";
  if (before === "unchanged") return false;
  const names = new Map<string, ToolClass>(tools.map((tool) => [tool.name, classifyTool(tool)]));
  // A tool that isn't listed now is judged as the worst it was seen as.
  for (const [name, known] of [...Object.entries(before.known), ...Object.entries(after.known)])
    if (!names.has(name))
      names.set(
        name,
        known.sig === "r"
          ? { kind: "read", marks: [] }
          : { kind: "write", marks: known.sig.slice(2).split(",").filter(Boolean) as ToolMark[] },
      );
  // With nothing listed there is nothing to compare tool by tool: only going down the presets is surely not more.
  if (!names.size) return !(after.level === "none" || after.level === before.level);
  return [...names].some(
    ([name, cls]) => RANK[toolState(after, name, cls).level] > RANK[toolState(before, name, cls).level],
  );
}

const knownOf = (tools: readonly ToolFacts[]): Record<string, KnownTool> =>
  Object.fromEntries(
    tools.map((tool) => [
      tool.name,
      {
        sig: signature(classifyTool(tool)),
        ...(toolTitle(tool) ? { title: toolTitle(tool).slice(0, 120) } : {}),
        ...(tool.description ? { description: tool.description.split("\n")[0]!.slice(0, 200) } : {}),
      },
    ]),
  );

export const toolTitle = (tool: ToolFacts) => tool.title ?? tool.annotations?.title ?? "";

/**
 * A level picked for an app: what is there now is what was decided about. Tools of before that aren't listed now (a disconnected
 * app) keep what was known of them. At "custom", each tool starts where it stood.
 */
export function withLevel(before: AppState, level: AppLevel, tools: readonly ToolFacts[], now: string): AppSetting {
  const had = before === "unchanged" ? {} : before.known;
  const known = { ...had, ...knownOf(tools) };
  if (level !== "custom") return { level, known, setAt: now };
  const levels: Record<string, ToolLevel> = {};
  for (const [name, seen] of Object.entries(known)) {
    const listed = tools.find((tool) => tool.name === name);
    const cls: ToolClass = listed
      ? classifyTool(listed)
      : seen.sig === "r"
        ? { kind: "read", marks: [] }
        : { kind: "write", marks: seen.sig.slice(2).split(",").filter(Boolean) as ToolMark[] };
    levels[name] = before === "unchanged" ? presetLevel("write", cls) : toolState(before, name, cls).level;
  }
  return { level, tools: levels, known, setAt: now };
}

/** One tool's own level: the app turns "custom", the others stay where they stood. */
export function withTool(
  before: AppState,
  name: string,
  level: ToolLevel,
  tools: readonly ToolFacts[],
  now: string,
): AppSetting {
  // Tools that are new stay new: deciding about one says nothing of the rest.
  const custom = withLevel(before, "custom", [], now);
  const known = { ...custom.known };
  const levels = { ...custom.tools };
  if (before === "unchanged") {
    Object.assign(known, knownOf(tools));
    for (const tool of tools) levels[tool.name] = presetLevel("write", classifyTool(tool));
  }
  const tool = tools.find((one) => one.name === name);
  if (tool) known[name] = knownOf([tool])[name]!;
  levels[name] = level;
  return { level: "custom", tools: levels, known, setAt: now };
}

const KNOWN_SIG = /^(r|w(:(pays|sends|deletes|unclear)(,(pays|sends|deletes|unclear))*)?)$/;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const isToolLevel = (value: unknown): value is ToolLevel => value === "no" || value === "ask" || value === "yes";
export const isAppLevel = (value: unknown): value is AppLevel => (APP_LEVELS as readonly unknown[]).includes(value);

/** A stored setting, or null: what can't be read is never guessed. */
export function parseSetting(value: unknown): AppSetting | null {
  if (!record(value) || !isAppLevel(value.level) || !record(value.known)) return null;
  const known: Record<string, KnownTool> = Object.create(null);
  for (const [name, entry] of Object.entries(value.known)) {
    if (!record(entry) || typeof entry.sig !== "string" || !KNOWN_SIG.test(entry.sig)) return null;
    known[name] = {
      sig: entry.sig,
      ...(typeof entry.title === "string" ? { title: entry.title } : {}),
      ...(typeof entry.description === "string" ? { description: entry.description } : {}),
    };
  }
  let tools: Record<string, ToolLevel> | undefined;
  if (value.tools !== undefined) {
    if (!record(value.tools)) return null;
    tools = Object.create(null) as Record<string, ToolLevel>;
    for (const [name, level] of Object.entries(value.tools)) {
      if (!isToolLevel(level)) return null;
      tools[name] = level;
    }
  }
  return {
    level: value.level,
    known: { ...known },
    ...(tools ? { tools: { ...tools } } : {}),
    ...(value.auto === true ? { auto: true } : {}),
    setAt: typeof value.setAt === "string" ? value.setAt : "",
  };
}

// ---------- what the page is told ----------

export type ToolView = {
  name: string;
  title: string;
  description: string;
  kind: ToolKind;
  marks: ToolMark[];
  level: ToolLevel;
  isNew: boolean;
};

export type AppView = {
  /** The app's slug, or "mcp:<name>" for one of the owner's MCP servers. */
  id: string;
  name: string;
  icon?: string;
  domain?: string;
  /** null: as before this existed. */
  level: AppLevel | null;
  /** "as before" is only offered back to an app that had it. */
  wasHere: boolean;
  connected: boolean;
  /** Whether the gateway sees this server's calls; false: it can't be limited here. */
  limitable: boolean;
  /** null: the tools couldn't be listed now; the levels stay as they are. */
  tools: ToolView[] | null;
  always: AlwaysView[];
};

/** A limited "Always": one tool, these values, up to this much. */
export type AlwaysView = {
  id: string;
  tool: string;
  toolTitle: string;
  recipient: string;
  others: number;
  max: { amount: number; currency?: string } | null;
  at: string;
};

/** Who else a bot takes messages from, as far as Kinbot knows. */
export type HearsFrom = { people: boolean; channels: ("telegram" | "whatsapp")[] };

export type ToolAccessView = {
  /** The gateway couldn't read the settings file: the bot's apps are refused until the owner resets it. */
  unreadable: boolean;
  /** With `unreadable`: the file was there and is gone. */
  missing?: boolean;
  /** Executor isn't set up, or this bot doesn't get it. */
  executor: "ok" | "off" | "unreachable";
  /** Whether any app is limited: then Executor's free-form programs are off for this bot. */
  limited: boolean;
  apps: AppView[];
  /** Whether who is looking may only tighten (someone invited). */
  tightenOnly: boolean;
  /** "No limits" is on: since when, and who turned it on. The levels in `apps` are the ones that hold again once it is off. */
  noLimits?: { at: string; by: string } | null;
  /** For the server's owner: who else could make this bot act, said before its limits are taken off. */
  hears?: HearsFrom;
};
