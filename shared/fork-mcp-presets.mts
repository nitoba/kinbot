// fork: the popular MCP servers a person can add without typing a command (issue #82, part 2; "Popular" in the add dialog). Each
// preset knows what it needs from the person (nothing, a folder, a key, or a sign-in the tool asks for itself) and builds the
// server the gateway saves. Commands and addresses are the ones the vendors publish (checked 2026-12-08: the Model Context
// Protocol servers' READMEs, Playwright's, Brave's, and the remote endpoints answer 401 without a sign-in, as OAuth servers do).

export type PresetNeed =
  | { kind: "nothing" }
  | { kind: "folder"; label: string; placeholder: string }
  | { kind: "key"; label: string; variable: string; help: string }
  | { kind: "sign-in"; with: string };

export type PresetServer =
  | { transport: "stdio"; command: string; args: string[]; env?: Record<string, string> }
  | { transport: "http"; url: string };

export type Preset = {
  id: string;
  /** The name the server is saved under (T3's name rule), unless it is taken. */
  name: string;
  title: string;
  blurb: string;
  needs: PresetNeed;
  /** Lower-case words the gallery's search reads besides the title and blurb. */
  tags: string[];
  /** A word on what it takes to run, for the tools that need something installed. */
  requires?: string;
  server: PresetServer;
};

export const PRESETS: readonly Preset[] = [
  {
    id: "github",
    name: "github",
    title: "GitHub",
    blurb: "Repos, issues, pull requests",
    needs: { kind: "sign-in", with: "GitHub" },
    tags: ["git", "code", "pr"],
    server: { transport: "http", url: "https://api.githubcopilot.com/mcp/" },
  },
  {
    id: "context7",
    name: "context7",
    title: "Context7",
    blurb: "Up-to-date library docs",
    needs: { kind: "sign-in", with: "Context7" },
    tags: ["docs", "libraries"],
    server: { transport: "http", url: "https://mcp.context7.com/mcp" },
  },
  {
    id: "playwright",
    name: "playwright",
    title: "Playwright",
    blurb: "Drive a real browser",
    needs: { kind: "nothing" },
    tags: ["browser", "web", "test"],
    requires: "Node.js",
    server: { transport: "stdio", command: "npx", args: ["@playwright/mcp@latest"] },
  },
  {
    id: "filesystem",
    name: "filesystem",
    title: "Filesystem",
    blurb: "Read and edit files you allow",
    needs: { kind: "folder", label: "Folder it may use", placeholder: "~/Documents" },
    tags: ["files", "folder", "disk"],
    requires: "Node.js",
    server: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem"] },
  },
  {
    id: "linear",
    name: "linear",
    title: "Linear",
    blurb: "Issues and projects",
    needs: { kind: "sign-in", with: "Linear" },
    tags: ["issues", "tasks", "projects"],
    server: { transport: "http", url: "https://mcp.linear.app/mcp" },
  },
  {
    id: "slack",
    name: "slack",
    title: "Slack",
    blurb: "Channels and messages",
    needs: { kind: "sign-in", with: "Slack" },
    tags: ["chat", "messages"],
    server: { transport: "http", url: "https://mcp.slack.com/mcp" },
  },
  {
    id: "brave-search",
    name: "brave-search",
    title: "Brave Search",
    blurb: "Web search",
    needs: {
      kind: "key",
      label: "Brave Search API key",
      variable: "BRAVE_API_KEY",
      help: "Make one at brave.com/search/api. It is kept in T3's secret store.",
    },
    tags: ["web", "search"],
    requires: "Node.js",
    server: { transport: "stdio", command: "npx", args: ["-y", "@brave/brave-search-mcp-server"] },
  },
  {
    id: "memory",
    name: "memory",
    title: "Memory",
    blurb: "A small knowledge graph",
    needs: { kind: "nothing" },
    tags: ["notes", "graph", "remember"],
    requires: "Node.js",
    server: { transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"] },
  },
  {
    id: "fetch",
    name: "fetch",
    title: "Fetch",
    blurb: "Read any web page",
    needs: { kind: "nothing" },
    tags: ["web", "page", "http"],
    requires: "uv (uvx)",
    server: { transport: "stdio", command: "uvx", args: ["mcp-server-fetch"] },
  },
];

export const presetOf = (id: string): Preset | undefined => PRESETS.find((preset) => preset.id === id);

/** The words under a preset's title: what the person has to give it. */
export function needLine(need: PresetNeed): string {
  switch (need.kind) {
    case "nothing":
      return "Nothing to set up";
    case "folder":
      return "Pick a folder";
    case "key":
      return "Needs an API key";
    case "sign-in":
      return `Sign in with ${need.with}`;
  }
}

/** Presets whose title, blurb or tags hold every word typed. */
export function searchPresets(query: string): readonly Preset[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return PRESETS;
  return PRESETS.filter((preset) => {
    const haystack = `${preset.title} ${preset.blurb} ${preset.tags.join(" ")}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** What the person typed for the preset: a folder or a key. */
export type PresetAnswers = { folder?: string; key?: string };

/** The body `PUT /api/mcp/servers/:name` takes for a preset, or what is missing in plain words. */
export function presetInput(
  preset: Preset,
  answers: PresetAnswers,
): { ok: true; input: Record<string, unknown> } | { ok: false; error: string } {
  const { needs, server } = preset;
  if (needs.kind === "folder" && !answers.folder?.trim()) return { ok: false, error: "Pick the folder it may use." };
  if (needs.kind === "key" && !answers.key?.trim()) return { ok: false, error: `Enter the ${needs.label}.` };
  if (server.transport === "http") return { ok: true, input: { enabled: true, url: server.url, headers: {} } };
  const args = [...server.args];
  if (needs.kind === "folder") args.push(answers.folder!.trim());
  const env: Record<string, string | { secret: string }> = { ...server.env };
  if (needs.kind === "key") env[needs.variable] = { secret: answers.key!.trim() };
  return { ok: true, input: { enabled: true, command: server.command, args, env } };
}
