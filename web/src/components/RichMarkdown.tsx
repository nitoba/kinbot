import {
  Children,
  isValidElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import type { ComponentType, JSX } from "react";
import {
  Streamdown,
  defaultComponents,
  type AnimateOptions,
  type Components,
  type ExtraProps,
  type StreamdownProps,
} from "streamdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math-extended";
import type Katex from "katex";
import { remarkBotLinks } from "../lib/remarkBotLinks";
import { remarkProse } from "../lib/remarkProse";
import { remarkDropHtml } from "../lib/remarkDropHtml";
import { remarkPhoneLinks } from "../lib/remarkPhoneLinks"; // (#302) a phone number is a link a finger can call
import { defaultUrlTransform } from "../lib/safeUrl";
import { remarkSecretMarks } from "../lib/kinbot/remarkSecretMarks";
import { MaskedText, SecretMark } from "./kinbot/SecretMark";
import { parseThreadLink } from "../lib/botMessages";
import { useFar } from "../lib/kinbot/lineWindow";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock";
import { MermaidDiagram } from "./MermaidDiagram";
import "katex/dist/katex.min.css";
import "./MermaidDiagram.css";
import { t } from "../lib/i18n";
import { foldIncludes } from "../../../shared/fold.mts";

export type RichMarkdownProps = {
  children: string;
  bots?: { slug: string; name: string }[];
  /** Renderers for the message's elements, each typed by its own tag (the code and pre renderers are this component's). */
  components?: {
    [Tag in Exclude<keyof JSX.IntrinsicElements, "pre" | "code">]?:
      ComponentType<JSX.IntrinsicElements[Tag] & ExtraProps> | Tag;
  };
  urlTransform?: StreamdownProps["urlTransform"];
  /**
   * The text is still arriving: its last block is repaired while unfinished, its new words fade in and a caret
   * follows them. A message that never streamed is rendered once, as it is.
   */
  streaming?: boolean;
};

/** The text a hast node holds, whatever the streaming animation wrapped its words in. */
function literalCode(
  node: { children?: ReadonlyArray<{ type: string; value?: string; children?: unknown }> } | undefined,
): string {
  return (
    node?.children
      ?.map((child) =>
        child.type === "text"
          ? (child.value ?? "")
          : child.type === "element"
            ? literalCode(child as Parameters<typeof literalCode>[0])
            : "",
      )
      .join("") ?? ""
  );
}

// KaTeX is a sixth of the app's startup code, and most chats have no formulas.
let loadedKatex: typeof Katex | undefined;

function MathMarkup({ source, display }: { source: string; display: boolean }) {
  const [katex, setKatex] = useState(() => loadedKatex);
  useEffect(() => {
    if (katex) return;
    let current = true;
    void import("katex")
      .then((module) => {
        loadedKatex = module.default;
        if (current) setKatex(() => loadedKatex);
      })
      .catch(() => {
        /* The formula stays readable as text. */
      });
    return () => {
      current = false;
    };
  }, [katex]);
  const html = useMemo(
    () =>
      katex && source.length <= 20000
        ? katex.renderToString(source, {
            displayMode: display,
            output: "htmlAndMathml",
            trust: false,
            throwOnError: false,
            strict: "ignore",
            maxExpand: 1000,
            maxSize: 20,
          })
        : null,
    [katex, source, display],
  );
  if (html === null) return <code className="rich-math-literal">{source}</code>;
  return (
    <span
      className={display ? "rich-math rich-math-display" : "rich-math"}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function RichCode({ node, children, className, ...props }: ComponentPropsWithoutRef<"code"> & ExtraProps) {
  if (className?.split(/\s+/).includes("math-inline")) return <MathMarkup source={literalCode(node)} display={false} />;
  return (
    <code {...props} className={className}>
      {typeof children === "string" ? <MaskedText text={children} /> : children}
    </code>
  ); // (#67) a masked secret in inline code
}

/** (#67) The span the secret marks become (`remarkSecretMarks`); any other span is left as it is. */
function RichSpan({ node: _node, children, ...props }: ComponentPropsWithoutRef<"span"> & ExtraProps) {
  const id = (props as Record<string, unknown>)["data-secret"];
  return typeof id === "string" ? <SecretMark id={id} /> : <span {...props}>{children}</span>;
}

function RichPre(props: ComponentPropsWithoutRef<"pre"> & ExtraProps) {
  const code = props.node?.children.find((child) => child.type === "element" && child.tagName === "code");
  if (code?.type === "element") {
    const classes = code.properties.className ?? [];
    const source = literalCode(code);
    if (classes.includes("math-display")) return <MathMarkup source={source} display />;
    if (classes.includes("language-mermaid")) return <MermaidDiagram source={source.replace(/\n$/, "")} />;
  }
  return <MarkdownCodeBlock {...props} />;
}

/** The plain text a rendered node shows, through the spans the word fade adds. */
export function textOfNode(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOfNode).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOfNode(node.props.children);
  return "";
}

/**
 * A wide table scrolls inside its own box. Only an overflowing table becomes a
 * focusable group, so short tables add no tab stop; the hint under it is the
 * visible, described cue that there are more columns. Tables with more than
 * three body rows also offer inline filtering and column sorting.
 */
function RichTable({ children, node: _node, ...props }: ComponentPropsWithoutRef<"table"> & ExtraProps) {
  const hintId = useId();
  const scroll = useRef<HTMLDivElement>(null);
  // Each time a field comes to the page, the browser's autofill styles and looks at every one there is, in sight or not.
  const far = useFar(scroll);
  const [scrollable, setScrollable] = useState(false);
  const [atEnd, setAtEnd] = useState(true);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ col: number; dir: "asc" | "desc" } | null>(null);

  const parts = Children.toArray(children);
  const thead = parts.find((c) => isValidElement(c) && c.type === "thead");
  const tbody = parts.find((c) => isValidElement(c) && c.type === "tbody");
  const bodyRows = isValidElement<{ children?: ReactNode }>(tbody) ? Children.toArray(tbody.props.children) : [];
  const interactive =
    isValidElement<{ children?: ReactNode }>(thead) &&
    isValidElement<{ children?: ReactNode }>(tbody) &&
    bodyRows.length > 3;

  const measure = () => {
    const element = scroll.current;
    if (!element) return;
    const overflows = element.scrollWidth > element.clientWidth + 1;
    setScrollable(overflows);
    setAtEnd(!overflows || element.scrollLeft + element.clientWidth >= element.scrollWidth - 1);
  };

  // Its first word comes once the table is laid out with the rest of the page: measuring here would lay the page out for each table.
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return measure();
    const observer = new ResizeObserver(measure);
    if (scroll.current) observer.observe(scroll.current);
    const table = scroll.current?.firstElementChild;
    if (table) observer.observe(table);
    return () => observer.disconnect();
  }, [interactive]);

  let headCells: ReactNode[] = [];
  let visibleRows: ReactNode[] = bodyRows;
  if (interactive) {
    const headRow = Children.toArray(thead.props.children)[0];
    headCells = isValidElement<{ children?: ReactNode }>(headRow) ? Children.toArray(headRow.props.children) : [];
    const needle = query.trim();
    visibleRows = bodyRows
      .filter((row) => foldIncludes(textOfNode(row), needle))
      .sort((a, b) => {
        if (!sort) return 0;
        const ca = isValidElement<{ children?: ReactNode }>(a) ? Children.toArray(a.props.children)[sort.col] : null;
        const cb = isValidElement<{ children?: ReactNode }>(b) ? Children.toArray(b.props.children)[sort.col] : null;
        const ta = textOfNode(ca).trim();
        const tb = textOfNode(cb).trim();
        const na = Number(ta.replace(/[$,%]/g, ""));
        const nb = Number(tb.replace(/[$,%]/g, ""));
        const cmp =
          Number.isFinite(na) && Number.isFinite(nb) && ta !== "" && tb !== "" ? na - nb : ta.localeCompare(tb);
        return sort.dir === "asc" ? cmp : -cmp;
      });
  }

  return (
    <div className="md-table" data-scrollable={scrollable ? "true" : undefined} data-at-end={atEnd ? "true" : "false"}>
      {interactive && (
        <div className="md-table-toolbar flex items-center justify-between gap-2 border-b border-line bg-card px-2.5 py-1.5">
          {far ? (
            <span className="w-44 text-[12px] text-faint">{query || t("table.filter")}</span>
          ) : (
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("table.filter")}
              aria-label={t("table.filterLabel")}
              className="w-44 bg-transparent text-[12px] outline-none placeholder:text-faint"
            />
          )}
          <span className="text-[11px] text-muted">
            {visibleRows.length} / {bodyRows.length}
          </span>
        </div>
      )}
      <div
        ref={scroll}
        className="md-table-scroll"
        role={scrollable ? "group" : undefined}
        aria-label={scrollable ? t("table.label") : undefined}
        aria-describedby={scrollable ? hintId : undefined}
        tabIndex={scrollable ? 0 : undefined}
        onScroll={() => {
          const element = scroll.current;
          if (element) setAtEnd(element.scrollLeft + element.clientWidth >= element.scrollWidth - 1);
        }}
      >
        {interactive ? (
          <table {...props}>
            <thead>
              <tr>
                {headCells.map((cell, idx) => (
                  <th
                    key={idx}
                    className="cursor-pointer select-none"
                    onClick={() =>
                      setSort((s) =>
                        s?.col === idx ? { col: idx, dir: s.dir === "asc" ? "desc" : "asc" } : { col: idx, dir: "asc" },
                      )
                    }
                  >
                    {isValidElement<{ children?: ReactNode }>(cell) ? cell.props.children : cell}
                    {sort?.col === idx ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{visibleRows}</tbody>
          </table>
        ) : (
          <table {...props}>{children}</table>
        )}
      </div>
      {scrollable && (
        <p className="md-table-hint" id={hintId}>
          {t("table.scrollHint")}
        </p>
      )}
    </div>
  );
}

// Streamdown ships Tailwind-styled renderers for every element; Kinbot's own CSS (`.md`) styles the plain tags.
const PLAIN = Object.fromEntries(Object.keys(defaultComponents).map((tag) => [tag, tag])) as Components;

// No rehype plugins: no raw HTML, no sanitizer passes. Bots write Markdown; `remarkDropHtml` removes the rest.
const NO_REHYPE: NonNullable<StreamdownProps["rehypePlugins"]> = [];
// An unfinished link is its text, and an unfinished image is its Markdown, until the rest arrives.
const REMEND = { linkMode: "text-only", images: false } as const;
// The words of one update fade in together (no stagger): a reply that lands in one piece would otherwise leave empty
// tables and bullets on screen for seconds. Within the motion rules (DESIGN.md "Interface viva": 120-200 ms, ease-out, opacity only).
const ANIMATED: AnimateOptions = { animation: "fadeIn", sep: "word", duration: 160, stagger: 0, easing: "ease-out" };

const defaultTransform: NonNullable<StreamdownProps["urlTransform"]> = (url) =>
  parseThreadLink(url) || url.startsWith("bot:") ? url : defaultUrlTransform(url);

/**
 * An image whose address was refused (an unsafe protocol, or the placeholder for a `![alt](url` still arriving)
 * has nothing to draw: no empty `src`, which would make the browser fetch the page again.
 */
const imageGuards = new WeakMap<object, ComponentType<ComponentPropsWithoutRef<"img"> & ExtraProps>>();
function guardImage(Image: ComponentType<ComponentPropsWithoutRef<"img"> & ExtraProps> | "img" | undefined) {
  const key = Image && Image !== "img" ? Image : imageGuards;
  let guarded = imageGuards.get(key);
  if (!guarded) {
    const Draw = Image ?? "img";
    guarded = function RichImage(props: ComponentPropsWithoutRef<"img"> & ExtraProps) {
      if (!props.src) return null;
      if (Draw === "img") {
        const { node: _node, ...img } = props;
        return <img {...img} />;
      }
      return <Draw {...props} />;
    };
    imageGuards.set(key, guarded);
  }
  return guarded;
}

/** Same object while its entries are the same: Streamdown re-renders a block when `components` changes. */
function useShallowStable<T extends Record<string, unknown>>(value: T): T {
  const kept = useRef(value);
  const a = kept.current,
    keys = Object.keys(value);
  if (a !== value && !(keys.length === Object.keys(a).length && keys.every((key) => Object.is(a[key], value[key]))))
    kept.current = value;
  return kept.current;
}

/** Changes the processor key when the URL rule changes: a block keeps its output until its plugins do. */
function remarkUrlRule(_rule?: unknown) {
  /* no transform: the rule itself is applied while rendering */
}

/** Drop-in message renderer. Caller retains workspace/link/image navigation. */
export function RichMarkdown({ children, bots = [], components, urlTransform, streaming = false }: RichMarkdownProps) {
  // A reply that streamed here stays in streaming mode once it ends, so its blocks are not rebuilt (code would
  // flash back to plain, and a table would forget its filter). One loaded finished renders once, as static.
  const streamed = useRef(false);
  if (streaming) streamed.current = true;
  const botsKey = JSON.stringify(bots);
  const transform = urlTransform ?? defaultTransform;
  const remarkPlugins = useMemo<NonNullable<StreamdownProps["remarkPlugins"]>>(
    () => [
      [remarkGfm, { singleTilde: false }],
      [remarkMath, { backslashDelimiters: true }],
      remarkProse,
      [remarkBotLinks, { bots: JSON.parse(botsKey) as RichMarkdownProps["bots"] }],
      remarkPhoneLinks,
      remarkSecretMarks,
      remarkDropHtml,
      [remarkUrlRule, transform],
    ],
    [botsKey, transform],
  );
  const parts = useShallowStable({
    ...PLAIN,
    table: RichTable,
    span: RichSpan,
    ...(components as Components),
    img: guardImage(components?.img as Parameters<typeof guardImage>[0]),
    pre: RichPre,
    code: RichCode,
  });
  return (
    <Streamdown
      skipHtml
      // A `\[` formula with a blank line in it splits into two blocks in streaming mode, so that reply is drawn again whole.
      mode={streaming || (streamed.current && !children.includes("\\[")) ? "streaming" : "static"}
      // Only unfinished text is repaired: in a finished reply a lone `*`, `_` or `<` is what the bot wrote.
      parseIncompleteMarkdown={streaming}
      isAnimating={streaming}
      animated={streaming ? ANIMATED : false}
      caret={streaming ? "block" : undefined}
      remend={REMEND}
      className="md-body contents"
      rehypePlugins={NO_REHYPE}
      remarkPlugins={remarkPlugins}
      components={parts}
      urlTransform={transform}
    >
      {children}
    </Streamdown>
  );
}
