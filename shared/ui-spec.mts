// (#204) The cards a bot draws in the chat ("Generative UI"). A bot writes a spec in json-render's flat shape (`root` and an
// `elements` map of `{ type, props, children }`), composed from the catalog below, and sends it with the `ui_show` tool. This
// file is the one place that says what a spec may hold. The gateway runs it on every call (its errors go back to the bot so it
// can fix the spec) and the page runs it again before it draws anything, so a spec that got into a conversation some other
// way is refused the same. It has no imports from npm (`shared/` is read by the gateway and the page, and neither resolves
// packages from here), which is also why it is hand-written and not a zod schema.
//
// SAFETY (the owner's rule, board 27): a card a bot draws must never pass for one of Kinbot's own requests. The catalog has
// no password field, no shield or lock icon and no amber border; the "Kinbot request" seal and `data-kin-trusted` are drawn
// by Kinbot alone, on its approval, secret and sign-in cards. A spec that asks for any of them is refused, by name, here.
// An answer can only become a chat message (`shared/ui-answer.mts`): it never approves, runs or signs in anything.
import { isPrivateAddress } from "./private-host.mts";
import { plainText } from "./plain-text.mts";
import {
  SEAL_EMOJI,
  asksSecretAround,
  asksSecretField,
  claimsSeal,
  foldText,
  namesKinbot,
  stripInvisible,
} from "./ui-words.mts";

/** What a spec may weigh. A bigger one comes back to the bot to be made smaller. */
export const UI_LIMITS = {
  bytes: 32_768,
  nodes: 120,
  depth: 6,
  errors: 20,
  rows: 60,
  columns: 8,
  items: 20,
  points: 120,
  options: 30,
  footerButtons: 3,
  /** A chart's numbers stay where its arithmetic does (1e308 minus -1e308 is no number at all). */
  number: 1e15,
} as const;

/** The icons a card may use: Kinbot's own, minus every one that could pass for a request of Kinbot's (shield, lock, key, vault). */
export const UI_ICONS = [
  "activity",
  "bell",
  "bell-off",
  "box",
  "calendar",
  "car",
  "chart",
  "check",
  "clock",
  "cloud",
  "coins",
  "cpu",
  "database",
  "file",
  "folder",
  "gift",
  "globe",
  "hard-drive",
  "heart",
  "home",
  "hourglass",
  "info",
  "laptop",
  "lightbulb",
  "mail",
  "map-pin",
  "moon",
  "package",
  "phone",
  "plane",
  "receipt",
  "refresh",
  "route",
  "server",
  "sparkles",
  "star",
  "sun",
  "tools",
  "user",
  "users",
  "wallet",
  "warning",
  "zap",
] as const;
export type UiIcon = (typeof UI_ICONS)[number];

/** The colours a chart, a bar or a tile may take besides the bot's own (`accent`). Amber is a badge's tone, never a border. */
export const UI_COLORS = [
  "accent",
  "teal",
  "orange",
  "pink",
  "violet",
  "blue",
  "green",
  "amber",
  "red",
  "gray",
] as const;
export const UI_TONES = ["neutral", "success", "warning", "danger", "info", "accent"] as const;

type Rule =
  | { kind: "text"; max: number; required?: boolean; multiline?: boolean; template?: boolean }
  | { kind: "enum"; values: readonly string[] }
  | { kind: "number"; min?: number; max?: number; integer?: boolean; required?: boolean }
  | { kind: "boolean" }
  | { kind: "icon" }
  | { kind: "url"; schemes: readonly ("https" | "http" | "mailto")[]; required?: boolean }
  | { kind: "name"; required: true }
  | { kind: "numbers"; max: number; min?: number; required?: boolean }
  | { kind: "texts"; max: number; length: number }
  | { kind: "values" }
  | { kind: "rows"; max: number; width: number; length: number; required?: boolean }
  | { kind: "list"; max: number; of: Shape; min?: number; required?: boolean }
  | { kind: "object"; of: Shape };
type Shape = Record<string, Rule>;

const text = (max: number, required = false): Rule => ({ kind: "text", max, required });
const oneOf = (...values: string[]): Rule => ({ kind: "enum", values });
const FIELD_NAME = /^[a-z][a-zA-Z0-9_]{0,29}$/;

type Children = "none" | "content" | "options";
type Component = { props: Shape; children: Children; max?: number; where?: "root" | "footer" | "option"; doc: string };

/** The catalog. `where` pins a type to one place: the root, the footer slot, or inside a Choice. */
export const UI_CATALOG: Record<string, Component> = {
  Card: {
    where: "root",
    children: "content",
    doc: "The root, always. title (the header), subtitle, icon, value (a figure at the header's right), hint (a line at the footer's left). Its children are the body; the footer slot holds its buttons.",
    props: { title: text(80, true), subtitle: text(120), icon: { kind: "icon" }, value: text(24), hint: text(120) },
  },
  Stack: {
    children: "content",
    doc: "Lays its children in a column or a row (row wraps on a phone).",
    props: {
      direction: oneOf("column", "row"),
      gap: oneOf("sm", "md", "lg"),
      align: oneOf("start", "center", "end", "stretch"),
    },
  },
  Grid: {
    children: "content",
    max: 8,
    doc: "Children side by side in 1 to 4 equal columns (one column on a phone). Plan cards, metric tiles.",
    props: { columns: { kind: "number", min: 1, max: 4, integer: true }, gap: oneOf("sm", "md", "lg") },
  },
  Group: {
    children: "content",
    doc: "A small label (and icon) over a set of children: 'Morning', 'When should I switch?'.",
    props: { label: text(80, true), icon: { kind: "icon" } },
  },
  Divider: { children: "none", doc: "A thin line.", props: {} },
  Text: {
    children: "none",
    doc: "Plain text. variant body|muted|small|label|heading|mono|big. tone neutral|success|danger|warning|accent. No markup: it is shown as written.",
    props: {
      text: { kind: "text", max: 600, required: true, multiline: true },
      variant: oneOf("body", "muted", "small", "label", "heading", "mono", "big"),
      tone: oneOf("neutral", "success", "danger", "warning", "accent"),
    },
  },
  Stat: {
    children: "none",
    doc: "A figure: label, prefix ('R$'), value, suffix ('per month'), delta ('4x slower') with tone good|bad|warning|neutral, a trend (up to 40 numbers, a sparkline) and a note. deltaAt end puts delta at the right edge.",
    props: {
      label: text(40),
      prefix: text(8),
      value: text(24, true),
      suffix: text(24),
      delta: text(40),
      tone: oneOf("neutral", "good", "bad", "warning"),
      deltaAt: oneOf("start", "end"),
      trend: { kind: "numbers", max: 40, min: 2 },
      note: text(60),
    },
  },
  Badge: {
    children: "none",
    doc: "A small seal for what changes the decision ('Recommended', 'Paid', 'Slow'). tone neutral|success|warning|danger|info|accent.",
    props: { text: text(24, true), tone: oneOf(...UI_TONES), icon: { kind: "icon" } },
  },
  Note: {
    children: "none",
    doc: "Your explanation in one or two sentences, on its own quiet panel.",
    props: { text: { kind: "text", max: 300, required: true }, icon: { kind: "icon" } },
  },
  Progress: {
    children: "none",
    doc: "A bar: value out of max (default 100) with a label, and the value written (valueLabel). Always write the value.",
    props: {
      value: { kind: "number", min: 0, max: 1_000_000_000, required: true },
      max: { kind: "number", min: 1, max: 1_000_000_000 },
      label: text(60),
      valueLabel: text(30),
      tone: oneOf("accent", "success", "danger", "warning", "neutral"),
    },
  },
  BarList: {
    children: "none",
    doc: "Parts of a total, with the value written. items: label, detail, value (a number, sets the bar), valueLabel, color, icon. stacked: true adds one bar of all the parts on top; mono writes the labels in a code font (paths, names).",
    props: {
      stacked: { kind: "boolean" },
      mono: { kind: "boolean" },
      items: {
        kind: "list",
        max: UI_LIMITS.items,
        min: 1,
        required: true,
        of: {
          label: text(40, true),
          detail: text(60),
          value: { kind: "number", min: 0, max: 1_000_000_000_000, required: true },
          valueLabel: text(30, true),
          color: oneOf(...UI_COLORS),
          icon: { kind: "icon" },
        },
      },
    },
  },
  Chart: {
    children: "none",
    doc: "A line, area or bar chart drawn by Kinbot. series: up to 3 of { name, values (numbers), color }. ticks: up to 5 labels for the x axis, spread evenly. marker: { index, label } flags the point that caused a change. label: what the chart shows, for a screen reader (required). The last value is highlighted.",
    props: {
      kind: oneOf("line", "area", "bar"),
      label: text(120, true),
      series: {
        kind: "list",
        max: 3,
        min: 1,
        required: true,
        of: {
          name: text(30, true),
          values: { kind: "numbers", max: UI_LIMITS.points, min: 2, required: true },
          color: oneOf(...UI_COLORS),
        },
      },
      ticks: { kind: "texts", max: 5, length: 16 },
      marker: {
        kind: "object",
        of: {
          index: { kind: "number", min: 0, max: UI_LIMITS.points, integer: true, required: true },
          label: text(30),
        },
      },
      unit: text(12),
    },
  },
  Steps: {
    children: "none",
    doc: "A process. items: title, meta (the time at the right), state done|now|next, text (what the current step is doing), progress (0-100) with progressLabel.",
    props: {
      items: {
        kind: "list",
        max: 12,
        min: 1,
        required: true,
        of: {
          title: text(60, true),
          meta: text(24),
          state: oneOf("done", "now", "next"),
          text: text(120),
          progress: { kind: "number", min: 0, max: 100 },
          progressLabel: text(40),
        },
      },
    },
  },
  Table: {
    children: "none",
    doc: "columns: [{ label, align start|end, mono }] (up to 8); rows: lists of text, one per column (up to 60; from 8 rows the rest is under 'Show more'); empty: what to say when there are no rows.",
    props: {
      caption: text(80),
      columns: {
        kind: "list",
        max: UI_LIMITS.columns,
        min: 1,
        required: true,
        of: { label: text(24, true), align: oneOf("start", "end"), mono: { kind: "boolean" } },
      },
      rows: { kind: "rows", max: UI_LIMITS.rows, width: UI_LIMITS.columns, length: 60, required: true },
      empty: text(80),
    },
  },
  List: {
    children: "none",
    doc: "Plain rows: title, description, trailing (a short value at the right), icon.",
    props: {
      items: {
        kind: "list",
        max: UI_LIMITS.items,
        min: 1,
        required: true,
        of: { title: text(80, true), description: text(100), trailing: text(30), icon: { kind: "icon" } },
      },
    },
  },
  Image: {
    children: "none",
    doc: "A picture from an https address. It is shown only after the person taps to load it (the address learns who looked). alt is required.",
    props: {
      src: { kind: "url", schemes: ["https"], required: true },
      alt: text(120, true),
      caption: text(120),
      ratio: oneOf("wide", "square", "tall"),
    },
  },
  Link: {
    children: "none",
    doc: "A link to an https, http or mailto address. It opens in a new tab and the address is shown.",
    props: { label: text(60, true), href: { kind: "url", schemes: ["https", "http", "mailto"], required: true } },
  },
  Choice: {
    children: "options",
    doc: "Pick one (or several with multiple). name (letters and digits, starts with a letter) is how buttons refer to it as {name}. layout rows|cards|chips|days|segmented|select. Its children are Option elements. required defaults to true for one, false for several; default lists the values chosen at first.",
    props: {
      name: { kind: "name", required: true },
      label: text(80),
      multiple: { kind: "boolean" },
      layout: oneOf("rows", "cards", "chips", "days", "segmented", "select"),
      required: { kind: "boolean" },
      default: { kind: "values" },
    },
  },
  Option: {
    where: "option",
    children: "content",
    doc: "One choice of a Choice: value, label, description, badge, trailing (a short figure at the right, a price), icon, disabled, dots (0-3: openings a day has, layout days), group (chips: a small heading over a run of options, 'Morning') with groupIcon. With layout days, description is the weekday over the label's number. With layout cards its children are the card's content.",
    props: {
      value: text(40, true),
      label: text(60, true),
      description: text(100),
      badge: text(20),
      trailing: text(24),
      group: text(24),
      groupIcon: { kind: "icon" },
      icon: { kind: "icon" },
      disabled: { kind: "boolean" },
      dots: { kind: "number", min: 0, max: 3, integer: true },
    },
  },
  Toggle: {
    children: "none",
    doc: "A yes or no. name, label, description, default, style switch|checkbox, icon.",
    props: {
      name: { kind: "name", required: true },
      label: text(80, true),
      description: text(100),
      default: { kind: "boolean" },
      style: oneOf("switch", "checkbox"),
      icon: { kind: "icon" },
    },
  },
  TextField: {
    children: "none",
    doc: "A field the person types in. name, label, placeholder, kind text|email|number|multiline, required, maxLength (up to 500). Never ask for a password, a code or a key here: those go through request_secret.",
    props: {
      name: { kind: "name", required: true },
      label: text(80, true),
      placeholder: text(80),
      kind: oneOf("text", "email", "number", "multiline"),
      required: { kind: "boolean" },
      maxLength: { kind: "number", min: 1, max: 500, integer: true },
      default: text(200),
    },
  },
  Button: {
    where: "footer",
    children: "none",
    doc: "Only in the footer slot, at most 3, at most one primary or danger. label; variant primary|soft|quiet|danger; icon. A tap sends a chat message: answer (what the message says; {name} is replaced by the person's choice in the Choice, Toggle or TextField of that name; without it the message is the label and, for a primary button, the person's choices) and receipt (the title of the card once answered, {name} works too).",
    props: {
      label: text(40, true),
      variant: oneOf("primary", "soft", "quiet", "danger"),
      icon: { kind: "icon" },
      answer: { kind: "text", max: 300, template: true },
      receipt: { kind: "text", max: 80, template: true },
    },
  },
};

/** Where a card says who it is from: Kinbot's name there would make it look like one of Kinbot's own. */
const SIGNED: Record<string, readonly string[]> = {
  Card: ["title", "subtitle", "hint", "value"],
  Badge: ["text"],
  Button: ["label", "receipt"],
  Option: ["badge"],
  Group: ["label"],
  Stat: ["label", "value"],
};

/** What Kinbot draws itself: a type, a prop or a word of these in a spec is refused with a reason, never ignored. */
const RESERVED_TYPE = /pass|secret|seal|trust|approv|sign.?in|login|auth|vault|lock|shield|key|token|pin\b|otp/i;
const RESERVED_PROP =
  /^(data-|aria-|style$|class|border|outline|shadow|html|dangerously|on[A-Z]|on$|visible|repeat|watch|slots?$|\$)/;
const AMBER = /amber|yellow|orange-?border|warn(?!ing)|attention/i;
export type UiNode = {
  type: string;
  props: Record<string, unknown>;
  children?: string[];
  slots?: { footer?: string[] };
};
export type UiSpec = { root: string; elements: Record<string, UiNode> };
export type UiCheck = { ok: true; spec: UiSpec } | { ok: false; errors: string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The names every object answers to (`constructor`, `toString`, `__proto__`): never a key or a field of a card. */
const RESERVED_KEYS = new Set([...Object.getOwnPropertyNames(Object.prototype), "prototype"]);

/** The address of something at home: T3's, a router's, a NAS's. A card has no business linking there. */
const HOME_HOST =
  /(?:^|\.)(?:localhost|local|lan|home|internal|intranet|private|corp|home\.arpa|ts\.net|localdomain)$/i;

/** What a chat reads as a command when a message starts with it, look-alikes included (NFKC turns "／" into "/"). */
export const startsCommand = (value: string): boolean =>
  /^[/\\!]|^[\u2044\u2215\u29f8\u2571]/.test(stripInvisible(plainText(value)).normalize("NFKC").trim());

/** A text as it may be drawn: no hidden or bidirectional characters, no secret-mark brackets, one line unless it may have more. */
export function cleanText(value: string, multiline = false): string {
  const plain = stripInvisible(plainText(value)).replace(/[⟦⟧]/g, "");
  return (multiline ? plain.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n") : plain.replace(/\s+/g, " ")).trim();
}

/** `{name}` references in a template. */
export const templateNames = (template: string): string[] =>
  [...template.matchAll(/\{([a-z][a-zA-Z0-9_]*)\}/g)].map((match) => match[1]!);

/** An address a card may draw or link: https (and http, mailto where the type allows), no sign-in in it, nothing on this computer or network. */
export function safeUrl(value: string, schemes: readonly string[]): string | null {
  // oxlint-disable-next-line no-control-regex -- the control characters are what it looks for
  if (value.length > 500 || /[\s\u0000-\u001f]/u.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const scheme = url.protocol.replace(/:$/, "");
  if (!schemes.includes(scheme)) return null;
  if (scheme === "mailto") return /^mailto:[^\s@/?#]+@[^\s@/?#]+(?:\?[^\s]*)?$/.test(value) ? url.href : null;
  if (url.username || url.password || !url.hostname) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (
    HOME_HOST.test(host) ||
    isPrivateAddress(host) ||
    host.includes(":") ||
    /^\d+(?:\.\d+){3}$/.test(host) ||
    !host.includes(".")
  )
    return null;
  return url.href;
}

type Ctx = { errors: string[]; path: string };
const fail = (ctx: Ctx, message: string) => {
  if (ctx.errors.length < UI_LIMITS.errors) ctx.errors.push(`${ctx.path}: ${message}`);
  else if (ctx.errors.length === UI_LIMITS.errors) ctx.errors.push("…and more. Fix these first.");
};

function sealProblem(value: string): string | null {
  if (claimsSeal(value)) return "uses the words of Kinbot's own request seal, which only Kinbot draws";
  if (SEAL_EMOJI.test(value)) return "has a lock, key or shield: those mean a request from Kinbot itself";
  return null;
}

function checkValue(rule: Rule, value: unknown, ctx: Ctx): unknown {
  switch (rule.kind) {
    case "text": {
      if (typeof value === "number" && Number.isFinite(value)) value = String(value);
      if (typeof value !== "string") return fail(ctx, "must be text");
      const cleaned = cleanText(value, rule.multiline);
      if (!cleaned) return rule.required ? fail(ctx, "can't be empty") : undefined;
      if ([...cleaned].length > rule.max)
        return fail(ctx, `is limited to ${rule.max} characters (it has ${[...cleaned].length})`);
      const seal = sealProblem(cleaned);
      if (seal) return fail(ctx, seal);
      if (rule.template) {
        const open = (cleaned.match(/\{/g) ?? []).length;
        if (open !== templateNames(cleaned).length) return fail(ctx, "has a { that isn't a {name} of a field");
      }
      return cleaned;
    }
    case "enum":
      if (typeof value === "string" && rule.values.includes(value)) return value;
      if (typeof value === "string" && AMBER.test(value))
        return fail(
          ctx,
          `"${value}" is refused: an amber tone belongs to Kinbot's own requests. Use one of ${rule.values.join(", ")}`,
        );
      return fail(ctx, `must be one of ${rule.values.join(", ")}`);
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return fail(ctx, "must be a number");
      if (rule.integer && !Number.isInteger(value)) return fail(ctx, "must be a whole number");
      if ((rule.min !== undefined && value < rule.min) || (rule.max !== undefined && value > rule.max))
        return fail(ctx, `must be between ${rule.min ?? "-∞"} and ${rule.max ?? "∞"}`);
      return value;
    case "boolean":
      return typeof value === "boolean" ? value : fail(ctx, "must be true or false");
    case "icon":
      if (typeof value === "string" && (UI_ICONS as readonly string[]).includes(value)) return value;
      if (typeof value === "string" && /shield|lock|key|vault|padlock|secure|password/i.test(value))
        return fail(ctx, `icon "${value}" is refused: shield, lock and key icons mean a request from Kinbot itself`);
      return fail(ctx, `icon must be one of ${UI_ICONS.join(", ")}`);
    case "url": {
      if (typeof value !== "string") return fail(ctx, "must be an address");
      const safe = safeUrl(value.trim(), rule.schemes);
      return (
        safe ??
        fail(
          ctx,
          `must be a plain ${rule.schemes.join(" or ")} address (no sign-in in it, nothing on a private network)`,
        )
      );
    }
    case "name":
      if (typeof value !== "string" || !FIELD_NAME.test(value))
        return fail(ctx, "must start with a lowercase letter and use only letters, digits and _ (at most 30)");
      if (RESERVED_KEYS.has(value)) return fail(ctx, "is a reserved word: choose another name");
      return asksSecretField(value)
        ? fail(ctx, "asks for something Kinbot collects itself (use request_secret)")
        : value;
    case "numbers":
      if (!Array.isArray(value) || value.some((entry) => typeof entry !== "number" || !Number.isFinite(entry)))
        return fail(ctx, "must be a list of numbers");
      if (value.length > rule.max || value.length < (rule.min ?? 0))
        return fail(ctx, `must have ${rule.min ?? 0} to ${rule.max} numbers (it has ${value.length})`);
      if (value.some((entry: number) => Math.abs(entry) > UI_LIMITS.number))
        return fail(ctx, `must have numbers of at most ${UI_LIMITS.number}`);
      return value;
    case "texts": {
      if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string"))
        return fail(ctx, "must be a list of text");
      if (value.length > rule.max) return fail(ctx, `must have at most ${rule.max} entries`);
      const cells = value.map((entry: string) => cleanText(entry));
      if (cells.some((cell) => [...cell].length > rule.length))
        return fail(ctx, `each entry is limited to ${rule.length} characters`);
      const seal = cells.map(sealProblem).find(Boolean);
      return seal ? fail(ctx, seal) : cells;
    }
    case "values": {
      const list = typeof value === "string" ? [value] : value;
      if (!Array.isArray(list) || list.length > UI_LIMITS.options || list.some((entry) => typeof entry !== "string"))
        return fail(ctx, "must be a value or a list of values");
      return list.map((entry: string) => cleanText(entry));
    }
    case "list": {
      if (!Array.isArray(value)) return fail(ctx, "must be a list");
      if (value.length > rule.max || value.length < (rule.min ?? 0))
        return fail(ctx, `must have ${rule.min ?? 0} to ${rule.max} entries (it has ${value.length})`);
      return value.map((entry, index) => {
        const inner = { errors: ctx.errors, path: `${ctx.path}[${index}]` };
        return checkShape(rule.of, entry, inner, `${ctx.path}[${index}]`);
      });
    }
    case "rows": {
      if (!Array.isArray(value)) return fail(ctx, "must be a list of rows, each a list of text");
      if (value.length > rule.max) return fail(ctx, `must have at most ${rule.max} rows (it has ${value.length})`);
      return value.map((row, index) =>
        checkValue({ kind: "texts", max: rule.width, length: rule.length }, row, {
          errors: ctx.errors,
          path: `${ctx.path}[${index}]`,
        }),
      );
    }
    case "object":
      return checkShape(rule.of, value, ctx, ctx.path);
  }
}

function checkShape(shape: Shape, value: unknown, ctx: Ctx, path: string): Record<string, unknown> | undefined {
  if (!isRecord(value)) return void fail({ ...ctx, path }, "must be an object");
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const inner = { errors: ctx.errors, path: `${path}.${key}` };
    if (/^data-kin|trusted/i.test(key)) {
      fail(inner, "is refused: Kinbot alone marks its own requests (data-kin-trusted)");
      continue;
    }
    if (/^(border|outline|amber|warn)/i.test(key)) {
      fail(inner, "is refused: a card has no border or amber of its own; Kinbot draws it");
      continue;
    }
    const rule = Object.hasOwn(shape, key) ? shape[key] : undefined;
    if (!rule) {
      fail(
        inner,
        RESERVED_PROP.test(key)
          ? "is refused: a card takes no style, class, markup, event or expression"
          : `isn't a prop here. Allowed: ${Object.keys(shape).join(", ") || "none"}`,
      );
      continue;
    }
    const checked = checkValue(rule, value[key], inner);
    if (checked !== undefined) out[key] = checked;
  }
  for (const [key, rule] of Object.entries(shape)) {
    const required = "required" in rule && rule.required;
    if (required && !Object.hasOwn(out, key) && !Object.hasOwn(value, key))
      fail({ ...ctx, path: `${path}.${key}` }, "is required");
  }
  return out;
}

/** The bot's input as an object: a JSON string is parsed, since a model often sends the spec as text. */
function parseInput(input: unknown): { value: unknown } | { error: string } {
  if (typeof input !== "string") return { value: input };
  try {
    return { value: JSON.parse(input) };
  } catch {
    return { error: "spec is text that isn't valid JSON. Send the spec as an object." };
  }
}

const isEmphasis = (node: UiNode) => node.props.variant === "primary" || node.props.variant === "danger";

export type ButtonVariant = "primary" | "soft" | "quiet" | "danger";
/** The look of each footer button. A button with no variant is quiet, except the last of a footer where none stands out: that one is the main action. */
export function buttonVariants(spec: UiSpec): Record<string, ButtonVariant> {
  const keys = footerKeys(spec);
  const explicit = keys.some((key) => isEmphasis(spec.elements[key]!));
  const out: Record<string, ButtonVariant> = {};
  keys.forEach((key, index) => {
    const variant = spec.elements[key]!.props.variant as ButtonVariant | undefined;
    out[key] = variant ?? (!explicit && index === keys.length - 1 ? "primary" : "quiet");
  });
  return out;
}

/** Checks a spec against the catalog. On success the spec comes back cleaned (hidden characters gone); on failure, every problem found, worded for the bot. */
export function checkUiSpec(input: unknown): UiCheck {
  try {
    return readSpec(input);
  } catch {
    // A card that can't be read is refused like any other: it never takes the conversation down with it.
    return { ok: false, errors: ["spec can't be read. Send { root, elements } as plain JSON."] };
  }
}

function readSpec(input: unknown): UiCheck {
  const parsed = parseInput(input);
  if ("error" in parsed) return { ok: false, errors: [parsed.error] };
  const raw = parsed.value;
  const errors: string[] = [];
  const top: Ctx = { errors, path: "spec" };
  if (!isRecord(raw)) return { ok: false, errors: ["spec must be an object with root and elements"] };
  let size = 0;
  try {
    size = new TextEncoder().encode(JSON.stringify(raw)).length;
  } catch {
    return { ok: false, errors: ["spec can't be read as JSON (a loop?)"] };
  }
  if (size > UI_LIMITS.bytes)
    return {
      ok: false,
      errors: [`spec is ${size} bytes; the limit is ${UI_LIMITS.bytes}. Show less.`],
    };
  for (const key of Object.keys(raw))
    if (key !== "root" && key !== "elements")
      fail(
        top,
        `"${key}" isn't part of a spec (only root and elements: Kinbot handles state, actions and visibility itself)`,
      );
  const { root, elements } = raw;
  if (typeof root !== "string" || !root) fail(top, "root must name an element");
  if (!isRecord(elements)) {
    fail(top, "elements must be an object of elements by key");
    return { ok: false, errors };
  }
  const keys = Object.keys(elements);
  if (keys.length === 0) fail(top, "elements is empty");
  if (keys.length > UI_LIMITS.nodes) fail(top, `has ${keys.length} elements; the limit is ${UI_LIMITS.nodes}`);
  if (errors.length) return { ok: false, errors };

  const clean = new Map<string, UiNode>();
  for (const key of keys) {
    const ctx = { errors, path: `elements.${key}` };
    const element = elements[key];
    if (RESERVED_KEYS.has(key)) {
      fail(ctx, "is a reserved word: choose another key");
      continue;
    }
    if (!/^[\w.:-]{1,40}$/.test(key)) fail(ctx, "keys are letters, digits and - _ . : (at most 40)");
    if (!isRecord(element)) {
      fail(ctx, "must be an object { type, props, children }");
      continue;
    }
    for (const extra of Object.keys(element)) {
      if (!["type", "props", "children", "slots"].includes(extra))
        fail(
          { ...ctx, path: `${ctx.path}.${extra}` },
          "isn't part of an element (only type, props, children and slots)",
        );
    }
    const type = element.type;
    if (typeof type !== "string") {
      fail(ctx, "needs a type");
      continue;
    }
    const component = Object.hasOwn(UI_CATALOG, type) ? UI_CATALOG[type] : undefined;
    if (!component) {
      fail(
        { ...ctx, path: `${ctx.path}.type` },
        RESERVED_TYPE.test(type)
          ? `"${type}" isn't in the catalog and never will be: password, secret, approval and sign-in requests are drawn by Kinbot itself (use request_secret to ask for a secret)`
          : `"${type}" isn't in the catalog. Use one of ${Object.keys(UI_CATALOG).join(", ")}`,
      );
      continue;
    }
    const props = element.props === undefined ? {} : element.props;
    const checked =
      checkShape(component.props, props, { errors, path: `${ctx.path}.props` }, `${ctx.path}.props`) ?? {};
    for (const [prop, value] of Object.entries(checked)) {
      if (typeof value !== "string") continue;
      const at = { ...ctx, path: `${ctx.path}.props.${prop}` };
      if (type === "TextField" && ["label", "placeholder", "default"].includes(prop) && asksSecretField(value))
        fail(at, "asks for a secret in a card. Use request_secret, which Kinbot draws itself and never shows");
      if (SIGNED[type]?.includes(prop) && namesKinbot(value))
        fail(
          at,
          "names Kinbot where a card says who it is from: only Kinbot's own cards do. Say it in the body instead",
        );
      if (type === "Button" && startsCommand(value)) fail(at, "can't start with /: an answer is words, not a command");
    }
    if (type === "Text" && ["heading", "big", "label"].includes(checked.variant as string))
      if (namesKinbot(checked.text as string))
        fail({ ...ctx, path: `${ctx.path}.props.text` }, "names Kinbot in a heading: only Kinbot's own cards do");
    const signed = `${checked.title ?? ""} ${checked.subtitle ?? ""}`;
    if (type === "Card" && (claimsSeal(signed) || namesKinbot(signed)))
      fail({ ...ctx, path: `${ctx.path}.props.subtitle` }, "uses the words of Kinbot's own request seal");
    const node: UiNode = { type, props: checked };
    if (element.children !== undefined) {
      if (!Array.isArray(element.children) || element.children.some((child) => typeof child !== "string"))
        fail({ ...ctx, path: `${ctx.path}.children` }, "must be a list of element keys");
      else if (component.children === "none" && element.children.length)
        fail({ ...ctx, path: `${ctx.path}.children` }, `${type} has no children`);
      else if (element.children.length) node.children = element.children as string[];
    }
    if (element.slots !== undefined) {
      const slots = element.slots;
      if (!isRecord(slots) || Object.keys(slots).some((slot) => slot !== "footer") || type !== "Card")
        fail({ ...ctx, path: `${ctx.path}.slots` }, "only Card has a slot: slots.footer, a list of Button keys");
      else if (!Array.isArray(slots.footer) || slots.footer.some((child) => typeof child !== "string"))
        fail({ ...ctx, path: `${ctx.path}.slots.footer` }, "must be a list of Button keys");
      else node.slots = { footer: slots.footer as string[] };
    }
    clean.set(key, node);
  }
  if (errors.length) return { ok: false, errors };

  // The tree: one root, each element used once, nothing left over, no deeper than the limit.
  const rootKey = root as string;
  const rootNode = clean.get(rootKey);
  if (!rootNode) fail(top, `root "${rootKey}" isn't one of the elements`);
  else if (rootNode.type !== "Card") fail({ errors, path: `elements.${rootKey}` }, "the root must be a Card");
  const seen = new Set<string>();
  const fields = new Map<string, string>();
  const walk = (
    key: string,
    depth: number,
    place: "root" | "body" | "footer" | "option",
    choice: UiNode | null = null,
  ) => {
    const node = clean.get(key);
    const ctx = { errors, path: `elements.${key}` };
    if (!node) return;
    if (seen.has(key)) return fail(ctx, "is used in two places (or in a loop): each element has one parent");
    seen.add(key);
    if (depth > UI_LIMITS.depth) return fail(ctx, `is nested ${depth} deep; the limit is ${UI_LIMITS.depth}`);
    const component = UI_CATALOG[node.type]!;
    if (component.where === "root" && place !== "root") fail(ctx, `${node.type} is the root only`);
    if (component.where === "footer" && place !== "footer") fail(ctx, "Button goes in the Card's slots.footer");
    if (component.where === "option" && place !== "option") fail(ctx, "Option goes inside a Choice");
    if (place === "footer" && node.type !== "Button") fail(ctx, "only a Button goes in the footer");
    if (place === "option" && node.type !== "Option") fail(ctx, "a Choice holds only Option elements");
    if (["Choice", "Toggle", "TextField"].includes(node.type)) {
      const name = node.props.name as string;
      if (fields.has(name)) fail(ctx, `the name "${name}" is used twice; every field needs its own`);
      fields.set(name, node.type);
      if (choice) fail(ctx, "is a field inside an Option, which holds only display elements");
    }
    if (node.type === "Choice") checkChoice(node, clean, ctx);
    if (node.children && node.children.length > (component.max ?? UI_LIMITS.options + 20))
      fail(ctx, `holds ${node.children.length} elements; the limit is ${component.max ?? UI_LIMITS.options + 20}`);
    if (node.type === "Choice" && node.children && node.children.length > UI_LIMITS.options)
      fail(ctx, `a Choice holds at most ${UI_LIMITS.options} options`);
    for (const child of node.children ?? []) {
      if (!clean.has(child)) fail({ errors, path: `${ctx.path}.children` }, `"${child}" isn't one of the elements`);
      else walk(child, depth + 1, node.type === "Choice" ? "option" : "body", node.type === "Option" ? node : choice);
    }
    for (const child of node.slots?.footer ?? []) {
      if (!clean.has(child)) fail({ errors, path: `${ctx.path}.slots.footer` }, `"${child}" isn't one of the elements`);
      else walk(child, depth + 1, "footer");
    }
  };
  if (rootNode) walk(rootKey, 1, "root");
  for (const key of keys)
    if (!seen.has(key) && rootNode)
      fail({ errors, path: `elements.${key}` }, "isn't used by any element. Remove it or put it in a children list");

  // The footer: at most three buttons and one that stands out, and every field has a button that sends it.
  const footer = (rootNode?.slots?.footer ?? []).flatMap((key) => clean.get(key) ?? []);
  if (rootNode && footer.length > UI_LIMITS.footerButtons)
    fail({ errors, path: `elements.${rootKey}.slots.footer` }, `at most ${UI_LIMITS.footerButtons} buttons`);
  if (footer.filter(isEmphasis).length > 1)
    fail(
      { errors, path: `elements.${rootKey}.slots.footer` },
      "at most one primary (or danger) button: the card ends in one main action",
    );
  if (rootNode && fields.size && !footer.length)
    fail({ errors, path: `elements.${rootKey}` }, "has fields but no button to send them: add one in slots.footer");
  else if (
    rootNode &&
    fields.size &&
    !footer.some(isEmphasis) &&
    footer.at(-1)?.props.variant !== undefined &&
    !footer.some((node) => templateNames(String(node.props.answer ?? "")).length)
  )
    fail(
      { errors, path: `elements.${rootKey}.slots.footer` },
      "no button sends the fields: make one primary, or name the fields in its answer",
    );
  const labels = new Set<string>();
  for (const node of footer) {
    const label = foldText(String(node.props.label ?? ""));
    if (labels.has(label))
      fail({ errors, path: `elements.${rootKey}.slots.footer` }, "two buttons have the same label: each needs its own");
    labels.add(label);
  }
  if ([...fields.values()].includes("TextField"))
    for (const [key, node] of clean)
      if (node.type !== "TextField" && textsOf(node.props).some(asksSecretAround))
        fail(
          { errors, path: `elements.${key}` },
          "asks for a secret in a card a person types in. Use request_secret, which Kinbot draws itself and never shows",
        );
  for (const key of rootNode?.slots?.footer ?? []) {
    const node = clean.get(key);
    for (const prop of ["answer", "receipt"] as const) {
      const template = node?.props[prop];
      if (typeof template !== "string") continue;
      for (const name of templateNames(template))
        if (!fields.has(name))
          fail(
            { errors, path: `elements.${key}.props.${prop}` },
            `{${name}} isn't the name of a Choice, Toggle or TextField`,
          );
    }
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, spec: { root: rootKey, elements: Object.fromEntries(clean) } };
}

/** Every text inside an element's props, the rows and items of a list included. */
const textsOf = (value: unknown): string[] =>
  typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(textsOf) : [];

/** A Choice a person can answer: options to pick, each with its own words and value, and a list drawn the way it is picked. */
function checkChoice(node: UiNode, clean: Map<string, UiNode>, ctx: Ctx) {
  const options = (node.children ?? []).flatMap((key) => {
    const option = clean.get(key);
    return option?.type === "Option" ? [option] : [];
  });
  if (!node.children?.length) return fail(ctx, "a Choice needs Option children");
  if (node.props.multiple === true && node.props.layout === "select")
    fail(ctx, "layout select picks one: use rows or chips with multiple");
  if (options.length && options.every((option) => option.props.disabled === true))
    fail(ctx, "has every Option disabled: there is nothing to choose");
  for (const prop of ["value", "label"] as const) {
    const seen = new Set<string>();
    for (const option of options) {
      const said = prop === "label" ? foldText(String(option.props.label ?? "")) : String(option.props.value ?? "");
      if (seen.has(said)) fail(ctx, `two Options have the same ${prop} "${said}": the answer would be ambiguous`);
      seen.add(said);
    }
  }
}

/** The element keys of a footer, in order. */
export function footerKeys(spec: UiSpec): string[] {
  return spec.elements[spec.root]?.slots?.footer ?? [];
}

/** Every field of a card, in the order the body draws them. */
export function uiFields(spec: UiSpec): { name: string; element: string; type: "Choice" | "Toggle" | "TextField" }[] {
  const out: { name: string; element: string; type: "Choice" | "Toggle" | "TextField" }[] = [];
  const visit = (key: string) => {
    const node = spec.elements[key];
    if (!node) return;
    if (node.type === "Choice" || node.type === "Toggle" || node.type === "TextField")
      out.push({ name: node.props.name as string, element: key, type: node.type });
    for (const child of node.children ?? []) visit(child);
  };
  visit(spec.root);
  return out;
}

/** The catalog as a short reference for the tool's description, built from the catalog itself so the two never differ. */
export function describeCatalog(): string {
  return Object.entries(UI_CATALOG)
    .map(
      ([type, component]) => `${type}: ${component.doc} Props: ${Object.keys(component.props).join(", ") || "none"}.`,
    )
    .join("\n");
}
