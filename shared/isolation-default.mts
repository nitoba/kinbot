// (#67) When isolation turns on by default. The criteria below are defined in docs/design/ISOLATION-DEFAULT.md; this file is
// the same list as data, so Settings › Isolation can show each one with its live state. Each criterion is a condition that is checked,
// never a promise: the default flips only when every one is met and the owner says so (a change of its own, not this file).

/** Where a gap of docs/design/ISOLATION.md stands. `tracked`: a child issue of #67 holds it. `closed`: nothing is left to do, and `note` says why. */
export type Gap = {
  id: string;
  /** The start of each bullet of ISOLATION.md this gap covers (markdown marks left out); a test reads the doc and checks every bullet is in one. */
  sources: string[];
  title: string;
  status: "tracked" | "closed";
  /** The issues that hold it (the first is the main one). */
  issues: number[];
  note?: string;
};

export const GAPS: readonly Gap[] = [
  {
    id: "os-user",
    sources: ["O bot roda como o mesmo usuário"],
    title: "Bots run as the same OS user",
    status: "closed",
    issues: [],
    note: "Decision (#157, 2026-12-10): bots don't get an OS user of their own for now; the sandbox is the layer.",
  },
  {
    id: "mcp-hooks",
    sources: ["Servidores MCP e hooks"],
    title: "MCP servers and hooks run outside Claude's sandbox",
    status: "tracked",
    issues: [158],
  },
  {
    id: "path-folders",
    sources: ["Outras pastas no PATH"],
    title: "PATH folders stay writable",
    status: "closed",
    issues: [],
    note: "Done in #159: read-only in a bot's session, and its own global installs go to its folder. What a link's target loads, deeper in a package, stays as it was in ~/.local/bin.",
  },
  {
    id: "running-sessions",
    sources: ["Sessões que já rodavam"],
    title: "Running sessions keep the old mounts",
    status: "closed",
    issues: [],
    note: "Done in #160: Kinbot lists them and a button restarts them.",
  },
  {
    id: "replaced-files",
    sources: ["Arquivos salvos com a opção ligada"],
    title: "A file Kinbot saves shows up in a session already running",
    status: "closed",
    issues: [],
    note: "Done in #248: with bots isolated Kinbot writes over these files instead of replacing them.",
  },
  {
    id: "config-links",
    sources: ["Links são recusados", "`~/.config` ou `KINBOT_HOME` por link"],
    title: "A config link blocks turning it on",
    status: "closed",
    issues: [],
    note: "Done in #161: following the link isn't safe (it sits where a bot writes); the refusal says which link and why, and the page gives the exact change to copy.",
  },
  {
    id: "config-changes",
    sources: ["Se a configuração vira link", "Link reparado zera", "Mudar a pasta de dados"],
    title: "The config folder changes under a running gateway",
    status: "closed",
    issues: [],
    note: "Done in #162: a repaired link keeps what it led to and Health says what was lost; a vault never gets a new key; a folder turned into a link closes the API with the fix to copy, and only the terminal turns isolation off then (the way in lives in that folder).",
  },
  {
    id: "codex",
    sources: ["Bots no Codex", "Wrapper para o Codex", "Codex (instância"],
    title: "Codex bots aren't isolated",
    status: "tracked",
    issues: [163],
  },
  {
    id: "browser",
    sources: ["O navegador"],
    title: "Shared browser and connected apps; browser profiles not hidden",
    status: "closed",
    issues: [],
    note: "Profiles done in #164: every one the sandbox can find reads empty in a bot's session, and the Access tab names the one it can't (--user-data-dir). The shared browser, T3's preview tools and Executor's apps are what a bot works with, by design; since #306 stage 0 a bot opens only T3's default browser profile.",
  },
  {
    id: "cookie-ports",
    sources: ["Uma página em outra porta"],
    title: "A page a bot serves on another port receives the owner's sign-in cookie",
    status: "closed",
    issues: [],
    note: "Done in #245: the cookie opens nothing without a key that only the page of Kinbot's own address keeps, and Kinbot holds both addresses that localhost means. While Kinbot is stopped, its address is anybody's.",
  },
  {
    id: "credentials-off",
    sources: ["Credenciais lidas com a opção"],
    title: "Credentials read while it was off are not rotated",
    status: "closed",
    issues: [],
    note: "Done in #165: one step replaces the vault key and the bot and webhook keys; T3's token and the password stay with the owner, and the step says so.",
  },
  {
    id: "persistence",
    sources: [
      "Outros pontos de persistência",
      "Arquivos de inicialização que não existem",
      "Fechar os pontos de persistência restantes",
    ],
    title: "Places a bot can plant something that runs later",
    status: "closed",
    issues: [],
    note: "Done in #167 and #168: start-up files, ~/.ssh, the desktop's launchers and bus services, what a shell or an editor loads, the version managers' programs, your T3 projects' .git and the desktop's sockets are held in a bot's session. The SSH agent stays by the owner's choice (#166), and a bot with no hardening shows a warning on its Access tab. Caches a program of yours reads again (~/.npm/_npx, ~/.cache) stay writable.",
  },
  {
    id: "login-limit",
    sources: ["O limite de login"],
    title: "One bot can use up the login limit",
    status: "closed",
    issues: [],
    note: "Done in #173: the kernel tells a proxy no bot can be (another user's, or the cloudflared Kinbot started) from a bot; each of its clients has its own count.",
  },
  {
    id: "executor-token",
    sources: ["O token do Executor não chega"],
    title: "The Executor token's old copies",
    status: "closed",
    issues: [],
    note: "Done in #174: the token leaves .env for the keys' folder, and Settings › Connectors says where old copies are and to revoke that token.",
  },
  {
    id: "locked-links",
    sources: ["`.mcp.json` que já é um link", "Uma pasta renomeada antes", "Links de nome fixo"],
    title: "Links the wrapper can't lock",
    status: "closed",
    issues: [],
    note: "Done in #175: fixed-name files and the database are never opened through a link while bots are isolated, and Health lists renamed copies. A `.mcp.json` link stays unlocked by design (nothing is written through it).",
  },
  {
    id: "command-mcp",
    sources: ["Servidores MCP de comando"],
    title: "Command MCP servers run as you",
    status: "tracked",
    issues: [177],
  },
  {
    id: "bot-folders",
    sources: ["Pasta de cada bot separada", "Dados privados que não são credenciais"],
    title: "Claude's history and other threads' attachments stay readable",
    status: "closed",
    issues: [],
    note: "Done in #178: a bot reads only its own. #306: .botapp holds only the shared memory in a project's session too, and the import's backups (~/kinbot-import-backup-*) read empty in both. By design a bot made from a project reads the attachments and typed secrets your own sessions there do, and a Claude account you open with a script of your own keeps its .claude.json in reach of the bot's Claude (its tools are refused it).",
  },
  {
    id: "keys-one-folder",
    sources: ["Segredos numa pasta só"],
    title: "Keys and tokens in one folder",
    status: "closed",
    issues: [],
    note: "Done in #170: the vault key, the tokens and the secrets in .env live in the keys' folder; the old copies stay, hidden by name, only while an older version can come back.",
  },
  {
    id: "macos",
    sources: ["macOS com `sandbox-exec`"],
    title: "macOS has no layer",
    status: "closed",
    issues: [],
    note: "Done in #78: a sandbox-exec profile from the same plan, tested on a real Mac. What it can't do that Linux does is the gap macos-limits.",
  },
  {
    id: "macos-limits",
    sources: ["macOS:"],
    title: "What sandbox-exec can't do that bubblewrap does",
    status: "tracked",
    issues: [276],
  },
  {
    id: "nested-repo-linux",
    sources: ["Um repositório que o bot faz na pasta dele, no Linux"],
    title: "A repository a bot makes in its folder runs as you on Linux",
    status: "closed",
    issues: [],
    note: "Done in #279, as the owner chose: the settings and hooks of the bot's own repository are locked, its clones have a folder of their own (repos/), and Health says which repository has a hook or a setting not known to be harmless, until it is accepted, and what it could not look at. Git you, your editor or T3 Code run in a folder a bot writes still obeys what is there: that is a warning, not a wall.",
  },
  {
    id: "home-project",
    sources: ["A pasta pessoal inteira como projeto"],
    title: "The whole home folder as a bot's project writes dotfiles the plan doesn't name",
    status: "closed",
    issues: [],
    note: "Done in #280: neither the home folder nor a folder that holds it becomes a bot's, whatever path leads there. On another machine only the path is judged. A bot already there keeps working, and Health names it.",
  },
  {
    id: "windows",
    sources: ["Windows:"],
    title: "Windows has no layer",
    status: "tracked",
    issues: [171],
  },
  {
    id: "git-no-bwrap",
    sources: ["O git do gateway sem bwrap"],
    title: "The gateway's git without bubblewrap",
    status: "tracked",
    issues: [172],
  },
  {
    id: "measure-and-test",
    sources: ["O guard depende", "Com a opção ligada, a rede", "Teste de ponta a ponta"],
    title: "Network behaviour, the guard and an end-to-end run are unmeasured",
    status: "tracked",
    issues: [176],
  },
  {
    id: "password-removed",
    sources: ["Senha que some"],
    title: "A password removed while it is on closes the API",
    status: "closed",
    issues: [],
    note: "By design: it fails closed, and `kinbot password` sets one from the terminal.",
  },
  {
    id: "rollback",
    sources: ["Voltar para uma versão anterior"],
    title: "Rolling back past the keys' move",
    status: "closed",
    issues: [],
    note: "Decision: no compatibility layer for the old folder.",
  },
  {
    id: "t3-token-missing",
    sources: ["`t3-token` que não existe"],
    title: "A t3-token that doesn't exist yet",
    status: "closed",
    issues: [],
    note: "A bot that plants it makes T3 refuse the gateway and gains nothing else.",
  },
  {
    id: "claude-credentials",
    sources: ["As credenciais do próprio Claude"],
    title: "Claude's own credentials",
    status: "closed",
    issues: [],
    note: "By design: the sandboxed `claude` needs them.",
  },
  {
    id: "bash-writes",
    sources: ["Com a opção ligada, o Bash do bot só"],
    title: "Bash writes only the bot's folder and the bots' folder",
    status: "closed",
    issues: [],
    note: "A documented limit, not a hole: edits elsewhere go through the Write tool.",
  },
  {
    id: "userdata-allowlist",
    sources: ["`~/.t3/userdata` por lista"],
    title: "T3's userdata by allow-list",
    status: "closed",
    issues: [],
    note: "Done in #101 (round 3): the folder reads empty in a bot session, with only attachments and secrets/files back.",
  },
  {
    id: "bot-grants",
    sources: ["Cada bot usava todo o Cofre, o Executor e os servidores MCP"],
    title: "Every bot used every Vault item, Executor and MCP server",
    status: "closed",
    issues: [],
    note: "Done in #306 stage 0.3: the shared key opens no bot tools, the Vault has a list per bot, and a new bot starts without Executor and with every MCP server off.",
  },
  {
    id: "shared-memory",
    sources: ["A memória comum dos bots"],
    title: "memory_remember everyBot writes what every bot reads",
    status: "closed",
    issues: [],
    note: "Done in #306 stage 1: one shared memory per organization (the first's stays `.botapp/shared-memory.md`); a bot writes and reads its own organization's, memory search reaches only the first's, and with two organizations no session finds a shared file in `.botapp`.",
  },
  {
    id: "link-previews",
    sources: ["Prévias de links (#302) são buscadas sem clique"],
    title: "Link previews are fetched without a click",
    status: "closed",
    issues: [],
    note: "A known limit (#302): a reply's links are fetched by the gateway when the reply is drawn, public addresses only; links whose query looks like a secret are skipped, and Settings › Appearance › Link previews turns every fetch off.",
  },
];

/** Limits of the secret mask (#67), tracked beside the gaps. */
export const MASKING_LIMITS: readonly { id: string; title: string; issue: number; note?: string }[] = [
  // A secret split across streamed deltas (#179) and the other text doors (#180) are closed (docs/design/ISOLATION.md).
  {
    id: "mask-binary",
    title: "A secret inside a PDF, a spreadsheet, a picture or the browser screen",
    issue: 253,
    note: "A known limit, by the owner's decision: the mask reads text only.",
  },
];

export type CriterionId = "gaps" | "git-sandbox" | "masking" | "two-weeks" | "macos";
export type CriterionState = "met" | "pending";
export type Criterion = { id: CriterionId; label: string; state: CriterionState; detail: string };
export type CriteriaAnswer = {
  criteria: Criterion[];
  met: number;
  total: number;
  /** Whether new installs start with isolation on. Never true here: the owner flips it, in a change of its own. */
  defaultOn: false;
  summary: string;
};

/** Days isolation has to run on this computer, with no broken bot, before criterion 4 is met. */
export const SOAK_DAYS = 14;
/** Whether a macOS sandbox exists (`sandbox-exec`, #78 U11: `server/isolation-macos.mts`, tested on a real Mac). */
export const MACOS_SANDBOX = true;

export type CriteriaFacts = {
  platform: string;
  /** Bubblewrap is here, so the sandbox can run (the same answer the switch gives). */
  supported: boolean;
  enabled: boolean;
  active: boolean | null;
  error: string | null;
  /** When the switch went on and has stayed on. */
  since: string | null;
  now: number;
  /** The secret mask is running, and how many secrets it knows. */
  masking: { running: boolean; known: number };
};

const DAY = 86_400_000;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The five criteria with their state on this computer. */
export function evaluateCriteria(facts: CriteriaFacts, gaps: readonly Gap[] = GAPS): CriteriaAnswer {
  const open = gaps.filter((gap) => gap.status === "tracked" && gap.issues.length === 0);
  const tracked = gaps.filter((gap) => gap.status === "tracked").length;
  const closed = gaps.filter((gap) => gap.status === "closed").length;
  const linux = facts.platform === "linux";
  const days = facts.since ? Math.floor((facts.now - Date.parse(facts.since)) / DAY) : 0;
  const soaked = facts.enabled && linux && facts.active === true && !facts.error && days >= SOAK_DAYS;

  const criteria: Criterion[] = [
    {
      id: "gaps",
      label: "Every gap in ISOLATION.md closed or tracked",
      state: open.length === 0 ? "met" : "pending",
      detail:
        open.length === 0
          ? `${plural(tracked, "gap")} tracked as issues, ${closed} closed`
          : `${plural(open.length, "gap")} with no issue yet`,
    },
    {
      id: "git-sandbox",
      label: "Gateway git runs in the bot's sandbox",
      state: facts.supported ? "met" : "pending",
      detail: facts.supported
        ? facts.enabled
          ? "On: git in a bot's folder runs in the sandbox"
          : "Ready: git runs in the sandbox once isolation is on"
        : linux
          ? "Needs bubblewrap on this computer"
          : facts.platform === "darwin"
            ? "Needs sandbox-exec on this Mac"
            : "Only on Linux and macOS for now",
    },
    {
      id: "masking",
      label: "Secrets masked in chat and audit",
      state: facts.masking.running ? "met" : "pending",
      detail: facts.masking.running
        ? `Masking ${plural(facts.masking.known, "known secret")} and token shapes`
        : "The mask isn't running",
    },
    {
      id: "two-weeks",
      label: "Two weeks on with no broken bot on Linux",
      state: soaked ? "met" : "pending",
      detail: !linux
        ? "Counted on Linux"
        : facts.error
          ? `Stopped by a problem: ${facts.error}`
          : !facts.enabled
            ? "Off here: turn isolation on to start the count"
            : facts.active === false
              ? "On, but T3 isn't launching the sandbox"
              : `On for ${plural(days, "day")} of ${SOAK_DAYS}`,
    },
    {
      id: "macos",
      label: "macOS has its own sandbox",
      state: MACOS_SANDBOX ? "met" : "pending",
      detail: MACOS_SANDBOX ? "Bots on a Mac run in sandbox-exec, from the same list" : "Not built yet (#78)",
    },
  ];
  const met = criteria.filter((criterion) => criterion.state === "met").length;
  const summary =
    met === criteria.length
      ? `${met} of ${criteria.length} · every criterion is met; the default changes when you approve it`
      : `${met} of ${criteria.length} · new installs still start with isolation off`;
  return { criteria, met, total: criteria.length, defaultOn: false, summary };
}
