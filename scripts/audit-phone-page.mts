// What phone-audit.mts runs inside the page, sent there as text: each function holds its own helpers and nothing from outside.
// `longData` makes people's data long before the app reads it; `measurePhone` says what doesn't fit; `pressables` and `press`
// open what a finger could open. Rects are what the eye sees (the text size is a zoom of <html>), `clientWidth` isn't.
/* oxlint-disable unicorn/consistent-function-scoping */

type Json = any;
export type Finding = {
  kind: string;
  /** Where: the element and its parent, by class. Two findings with the same kind and the same `what` have one cause. */
  what: string;
  text: string;
  detail: string;
  box: [number, number, number, number];
};
export type Target = { look: string; nth: number; name: string; kind: string };

/** Names as long as a real person's: every answer the app reads goes through JSON.parse or json(). */
export function longData(how: { locale: string; text: "normal" | "largest" | "browser" }) {
  // The fixture is on this computer: a machine with no network isn't a person without internet.
  Object.defineProperty(Navigator.prototype, "onLine", { get: () => true, configurable: true });
  localStorage.setItem("kinbot.language", how.locale);
  localStorage.setItem("kinbot.textSize", how.text === "largest" ? "xl" : "m");
  if (how.text === "browser") {
    // Android's text scaling: every font grows, the page doesn't.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("html { text-size-adjust: 130% !important; }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }
  const threads = ((window as Json).auditThreads = new Map<string, string>());
  const rooms = ((window as Json).auditRooms = new Set<string>());
  const seen = new WeakSet();
  const NAMES = ["Maria Aparecida de Albuquerque Cavalcanti", "João Guilherme Vasconcelos do Nascimento Filho"];
  const TITLES = [
    "Fechamento mensal com a conciliação do extrato",
    "relatorio_financeiro_consolidado_2026_versao_final_revisada.xlsx",
    "e o orçamento de R$ 12.345,67 da reforma",
  ];
  const pick = (list: string[], key: string) =>
    list[[...key].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % list.length]!;
  const walk = (value: Json): Json => {
    if (!value || typeof value !== "object" || seen.has(value)) return value;
    seen.add(value);
    const longer = (key: string, words: string) => {
      if (typeof value[key] === "string" && value[key] && !value[key].includes(words)) value[key] += ` ${words}`;
    };
    if ("mainThreadId" in value && "slug" in value && typeof value.name === "string")
      value.name = `${value.name} Assistente Financeiro da Agropecuária`.slice(0, 60);
    else if (typeof value.projectId === "string" && typeof value.id === "string" && "modelSelection" in value) {
      threads.set(value.id, value.projectId);
      longer("title", pick(TITLES, value.id));
    } else if (Array.isArray(value.members) && typeof value.id === "string" && typeof value.name === "string") {
      rooms.add(value.id);
      longer("name", "Planejamento Financeiro Anual");
    } else if (typeof value.slug === "string" && "capabilities" in value) longer("name", "Pensamento Estendido (1M)");
    else if ("schedule" in value && typeof value.name === "string") longer("name", pick(TITLES, value.name));
    else if (typeof value.personId === "string" && typeof value.name === "string")
      value.name = pick(NAMES, value.personId);
    else if (typeof value.id === "string" && "color" in value && "logo" in value && typeof value.name === "string")
      longer("name", "Consultoria e Desenvolvimento Sustentável Ltda.");
    if (typeof value.instanceId === "string" && Array.isArray(value.models) && !value.displayName?.includes("Conta"))
      value.displayName = `${value.displayName ?? value.driver} Conta Secundária`;
    if (typeof value.email === "string" && value.email.includes("@"))
      value.email = "financeiro.contabilidade@empresaagropecuaria.example";
    for (const key in value) walk(value[key]);
    return value;
  };
  const parse = JSON.parse;
  JSON.parse = (text, reviver) => walk(parse(text, reviver));
  const json = Response.prototype.json;
  // The fixture can't write the Vault (Node's permission model has no fsync): two logins stand in for a full one.
  const LOGINS = [
    ["Prefeitura de São José dos Campos NFS-e", "https://notafiscal.sjc.sp.gov.br/prestador", "12.345.678/0001-90"],
    ["Banco", "https://banco.example", "maria.aparecida.cavalcanti@empresaagropecuaria.example"],
  ].map(([title, website, username], at) => ({
    id: `audit-login-${at}`,
    type: "login",
    title,
    website,
    username,
    hasPassword: true,
    notes: at
      ? ""
      : "Acesso com usuário e senha do emissor (notafiscal.sjc.sp.gov.br/login). Emite as notas da consultoria.",
    createdAt: "2026-11-03T12:00:00.000Z",
    updatedAt: "2026-12-10T12:00:00.000Z",
  }));
  Response.prototype.json = async function () {
    const said = await json.call(this);
    if (/\/api\/vault(\?|$)/.test(this.url) && Array.isArray(said?.items) && !said.items.length) said.items = LOGINS;
    return walk(said);
  };
}

/** Everything on view that doesn't fit a phone. `foot`: the page is scrolled to its end, so what is covered stays covered. */
export function measurePhone(foot: boolean): Finding[] {
  const found: Finding[] = [];
  const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
  const wideOf = document.documentElement.clientWidth; // the window's, whatever the zoom; innerWidth grows with what overflows
  const tallOf = innerHeight;
  const style = (el: Element) => getComputedStyle(el);
  const words = (el: Element) => (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
  const nameOf = (el: Element) =>
    el.tagName.toLowerCase() +
    [...el.classList]
      .filter((name) => !/[[\]:!/]/.test(name))
      .slice(0, 4)
      .map((name) => `.${name}`)
      .join("");
  const where = (el: Element) => [el.parentElement, el].flatMap((one) => (one ? [nameOf(one)] : [])).join(" > ");
  const add = (kind: string, el: Element, detail: string, box = el.getBoundingClientRect()) =>
    found.push({
      kind,
      what: where(el),
      text: words(el).slice(0, 70),
      detail,
      box: [box.x, box.y, box.width, box.height],
    });
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return (
      box.width > 1 &&
      box.height > 1 &&
      box.bottom > 0 &&
      box.top < tallOf &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      !el.closest("[aria-hidden=true], [inert], .sr-only")
    );
  };
  /** What a finger on this point finds. */
  const at = (x: number, y: number) => document.elementFromPoint(x, y);
  const same = (a: Element | null, b: Element) => !!a && (a === b || b.contains(a) || a.contains(b));
  /** The nearest box around `el` that cuts what passes its sides. */
  const cutter = (el: Element) => {
    for (let up = el.parentElement; up && up !== document.documentElement; up = up.parentElement) {
      const { overflowX, textOverflow, position } = style(up);
      if (/auto|scroll/.test(overflowX)) return { up, fine: up.scrollWidth > up.clientWidth + 1 };
      if (overflowX !== "visible") return { up, fine: textOverflow === "ellipsis" };
      if (position === "fixed") return null;
    }
    return null;
  };
  const scroller = (el: Element, side: "x" | "y") => {
    for (let up = el.parentElement; up; up = up.parentElement) {
      const look = style(up);
      if (/auto|scroll/.test(side === "x" ? look.overflowX : look.overflowY)) return up;
    }
    return null;
  };
  /** Inside something that slides sideways, past the edge is a finger away. */
  const slides = (el: Element) => {
    const pane = scroller(el, "x");
    return !!pane && pane.scrollWidth > pane.clientWidth + 1;
  };
  /** The letters of a text node: one box for each run of a line, as tall as the letters' line. */
  const linesOf = (node: Node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 1);
  };
  const LIVE =
    "button, a[href], input, select, textarea, summary, [role=button], [role=tab], [role=menuitem], [role=menuitemradio], [role=option], [role=switch], [role=radio], [role=checkbox]";
  const READ = ".md, pre, code, svg, textarea, .xterm, .uic-canvas, [data-sample], .shiki, table"; // read, not a layout of the app's

  /** The part of a line the boxes around it let show. */
  const seenPart = (el: Element, lines: DOMRect[]) => {
    let [left, top, right, bottom] = [0, 0, wideOf, tallOf];
    for (let up: Element | null = el; up && up !== document.documentElement; up = up.parentElement) {
      const look = style(up);
      const box = up.getBoundingClientRect();
      if (look.overflowX !== "visible" && look.display !== "inline")
        [left, right] = [Math.max(left, box.left), Math.min(right, box.right)];
      if (look.overflowY !== "visible" && look.display !== "inline")
        [top, bottom] = [Math.max(top, box.top), Math.min(bottom, box.bottom)];
      if (look.position === "fixed") break;
    }
    return lines.flatMap((line) => {
      const [x, y] = [Math.max(line.left, left), Math.max(line.top, top)];
      const [w, h] = [Math.min(line.right, right) - x, Math.min(line.bottom, bottom) - y];
      return w > 1 && h > 1 ? [new DOMRect(x, y, w, h)] : [];
    });
  };

  const paint = (el: Element) => {
    const look = style(el);
    const ground = !/, 0\)$|transparent/.test(look.backgroundColor) || look.backgroundImage !== "none";
    return {
      ground,
      edge: Number.parseFloat(look.borderBottomWidth) > 0 && Number.parseFloat(look.borderLeftWidth) > 0,
    };
  };
  /** A card, a tile, a button: a shape with a ground or an edge of its own and round corners. */
  const drawn = (el: Element) => {
    const { ground, edge } = paint(el);
    return (ground || edge) && Number.parseFloat(style(el).borderTopLeftRadius) >= 6;
  };
  const FOOT = ".dialog-footer, .kin-modal-foot, [data-foot]";

  const texts: { el: HTMLElement; lines: DOMRect[]; seen: DOMRect[] }[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!el || !node.textContent!.trim() || !shown(el) || el.closest("script, style, option")) continue;
    const lines = linesOf(node);
    if (lines.length) texts.push({ el, lines, seen: seenPart(el, lines) });
  }

  // 1. The page, or a box in it, that slides sideways.
  if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
    add("page-sideways", document.documentElement, `${document.documentElement.scrollWidth}`);
  for (const el of document.querySelectorAll<HTMLElement>("body *")) {
    const look = style(el);
    if (
      /auto|scroll/.test(look.overflowX) &&
      el.scrollWidth > el.clientWidth + 2 &&
      shown(el) &&
      !el.matches(".kin-strip-row, pre, textarea, .md *, [class*=table], [class*=code], [class*=diff], [data-sideways]")
    )
      add("sideways", el, `${el.scrollWidth} in ${el.clientWidth}`);
  }

  // 2. Text past the screen, cut, or crushed.
  for (const { el, lines, seen } of texts) {
    if (el.closest(READ) || (el.clientWidth === 1 && el.clientHeight === 1)) continue; // 1 px: for a screen reader
    const look = style(el);
    const right = Math.max(...lines.map((line) => line.right));
    const left = Math.min(...lines.map((line) => line.left));
    const ellipsis = look.textOverflow === "ellipsis" || look.webkitLineClamp !== "none";
    const cut = cutter(el);
    const inSlide = slides(el);
    if (!ellipsis && !cut?.fine && !inSlide && (right > wideOf + 1 || left < -1))
      add("off-screen", el, `${Math.round(left)}..${Math.round(right)} of ${Math.round(wideOf)}`);
    else if (!ellipsis && el.scrollWidth > el.clientWidth + 1 && /hidden|clip/.test(look.overflowX) && el.clientWidth)
      add("cut", el, `${el.scrollWidth} in ${el.clientWidth}`);
    else if (!ellipsis && cut && !cut.fine) {
      const edge = cut.up.getBoundingClientRect();
      if ((right > edge.right + 2 || left < edge.left - 2) && left < edge.right && !inSlide)
        add("cut", el, `${Math.round(right - edge.right)} past ${nameOf(cut.up)}`);
    }
    // Text out of the box it is drawn in: a height that was fixed for one line, or a name wider than its chip.
    for (let box: Element | null = el, hops = 0; box && hops < 4; box = box.parentElement, hops++) {
      const frame = style(box);
      if (/auto|scroll/.test(frame.overflowY)) break;
      if (/absolute|fixed/.test(frame.position) && box !== el) break;
      if ((!paint(box).ground && !paint(box).edge) || frame.display === "inline") continue;
      const edge = box.getBoundingClientRect();
      const low = Math.max(...seen.map((line) => line.bottom));
      const high = Math.min(...seen.map((line) => line.top));
      if (frame.overflowY === "visible" && (low > edge.bottom + 3 || high < edge.top - 3))
        add(
          "spill",
          box,
          `text ${Math.round(high)}..${Math.round(low)} in ${Math.round(edge.top)}..${Math.round(edge.bottom)}`,
        );
      else if (frame.overflowX === "visible" && !ellipsis && !cut?.fine && right > edge.right + 2)
        add("spill", box, `${Math.round(right - edge.right)} past its right`);
      break;
    }
    if (/hidden|clip/.test(look.overflowY) && look.webkitLineClamp === "none" && el.scrollHeight > el.clientHeight + 5)
      if (el.clientHeight) add("cut-below", el, `${el.scrollHeight} tall in ${el.clientHeight}`);
    if (ellipsis && el.scrollWidth > el.clientWidth + 1 && look.webkitLineClamp === "none") {
      const share = el.clientWidth / el.scrollWidth;
      const head = !!el.closest("header, h1, h2, [class*=header], [class*=title], [class*=-head]");
      if (el.clientWidth < 100 || (head && share < 0.6))
        add("short", el, `${Math.round(share * 100)}% of it, ${el.clientWidth}px`);
    }
  }

  // 3. A narrow column of text beside a control, and a last line of one word.
  const blocks = new Map<Element, DOMRect[]>();
  for (const { el, seen: lines } of texts) {
    let block: Element = el;
    while (block.parentElement && /inline|contents/.test(style(block).display)) block = block.parentElement;
    blocks.set(block, [...(blocks.get(block) ?? []), ...lines]);
  }
  const rowsOf = (lines: DOMRect[]) => {
    const tops: DOMRect[][] = [];
    for (const line of lines.toSorted((a, b) => a.top - b.top)) {
      const row = tops.find((one) => Math.abs(one[0]!.top + one[0]!.height / 2 - line.top - line.height / 2) < 7);
      if (row) row.push(line);
      else tops.push([line]);
    }
    return tops;
  };
  for (const [block, lines] of blocks) {
    if (block.closest("pre, code, svg, .xterm, .uic-canvas, table")) continue;
    const rows = rowsOf(lines);
    const box = block.getBoundingClientRect();
    if (rows.length >= 3 && box.width < 124) add("narrow", block, `${rows.length} lines in ${Math.round(box.width)}px`);
    const button = block.closest("button, a[href], [role=button], [role=tab]");
    const label = button && button.textContent!.trim() === block.textContent!.trim() && block.textContent!.length < 48;
    if (label && rows.length > 1 && style(button).textAlign === "center") add("wrap", button, `${rows.length} lines`);
    const title = block.matches("h1, h2, h3, h4, [class*=title]") && !block.closest(".md");
    if (rows.length > 1 && (title || label)) {
      const last = rows.at(-1)!;
      const wide = Math.max(...last.map((one) => one.right)) - Math.min(...last.map((one) => one.left));
      const range = document.createRange();
      range.selectNodeContents(block);
      const text = block.textContent!.trim();
      const word = text.split(/\s+/).at(-1)!;
      const size = Number.parseFloat(style(block).fontSize) * zoom;
      if (wide < box.width * 0.34 && wide < word.length * size * 0.72 && text.includes(" "))
        add("one-word", block, `"${word}" alone`);
    }
  }

  // A line that starts with the dot between two things.
  for (const { el } of texts)
    for (const node of el.childNodes) {
      if (node.nodeType !== 3 || !/\S\s*·/.test(node.textContent!)) continue;
      const text = node.textContent!;
      const topOf = (index: number) => {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        return range.getBoundingClientRect().top;
      };
      for (let index = text.indexOf("·"); index > 0; index = text.indexOf("·", index + 1)) {
        const before = text.slice(0, index).trimEnd().length - 1;
        if (before >= 0 && topOf(index) > topOf(before) + 8) {
          add("dot-first", el, text.slice(Math.max(0, index - 12), index + 12));
          break;
        }
      }
    }

  // 4. Letters over other letters.
  const seenPair = new Set<string>();
  for (let i = 0; i < texts.length; i++)
    for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i]!;
      const b = texts[j]!;
      if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el) || a.el.closest(READ) || b.el.closest(READ))
        continue;
      for (const x of a.seen)
        for (const y of b.seen) {
          const wide = Math.min(x.right, y.right) - Math.max(x.left, y.left);
          const tall = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
          if (wide < 4 || tall < Math.min(x.height, y.height) * 0.45) continue;
          const midX = Math.max(x.left, y.left) + wide / 2;
          const midY = Math.max(x.top, y.top) + tall / 2;
          const top = at(midX, midY);
          if (!same(top, a.el) && !same(top, b.el)) continue;
          // One of them under an opaque layer isn't read, so nothing is over it.
          const stack = document.elementsFromPoint(midX, midY);
          const [p, q] = [stack.findIndex((one) => same(one, a.el)), stack.findIndex((one) => same(one, b.el))];
          if (p < 0 || q < 0) continue;
          const [low, high] = [Math.min(p, q), Math.max(p, q)];
          const opaque = (one: Element) =>
            !/, 0\)$|transparent/.test(style(one).backgroundColor) && !/ \/ /.test(style(one).backgroundColor);
          // A bar that lets touches through isn't among those at the point: what is scrolled under it is hidden all the same.
          const bar = stack[low]!.closest("header");
          if (stack.slice(low, high).some(opaque) || (bar && !bar.contains(stack[high]!) && opaque(bar))) continue;
          const key = `${where(a.el)}|${where(b.el)}`;
          if (seenPair.has(key)) continue;
          seenPair.add(key);
          add("over", a.el, `with "${words(b.el).slice(0, 40)}" ${Math.round(wide)}x${Math.round(tall)}`);
        }
    }

  // 5. Controls: past the edge, on each other, covered, too small for a finger.
  const live = [...document.querySelectorAll<HTMLElement>(LIVE)].filter(
    (el) => shown(el) && !el.closest(".uic-canvas"),
  );
  for (const el of live) {
    const box = el.getBoundingClientRect();
    const inSlide = slides(el);
    if (!inSlide && (box.right > wideOf + 1 || box.left < -1) && style(el).position !== "absolute")
      add("off-screen", el, `${Math.round(box.left)}..${Math.round(box.right)} of ${Math.round(wideOf)}`);
    const midX = box.left + box.width / 2;
    const midY = box.top + box.height / 2;
    if (midX < 0 || midX > wideOf || midY < 0 || midY > tallOf || el.matches(":disabled")) continue;
    const hit = at(midX, midY);
    const label = el.closest("label") ?? (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null);
    const mine = (one: Element | null) => same(one, el) || (!!label && same(one, label));
    if (!mine(hit)) {
      const cover = hit?.closest(
        "[role=dialog], [role=menu], [role=listbox], [data-bot-modal], .kin-modal-backdrop, .kf-toast",
      );
      // What floats over the whole page (the details, a menu's ground) isn't in the way: it closes.
      let float: Element | null = hit;
      while (float && !(/fixed/.test(style(float).position) && !float.contains(el))) float = float.parentElement;
      if (float && float.getBoundingClientRect().height > tallOf * 0.5) continue;
      const pane = scroller(el, "y");
      if (pane && hit?.closest(".kin-jump")) continue; // "Go to the latest" leaves when the pane is at its end
      const box2 = pane?.getBoundingClientRect();
      const inPane = !box2 || (midY > box2.top && midY < box2.bottom);
      // A pane that still scrolls can bring it out from under; at its end it stays there.
      const low = midY > tallOf / 2;
      const stuck =
        !pane || (low ? foot && pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2 : pane.scrollTop < 2);
      if (hit && !cover && inPane && stuck && style(el).pointerEvents !== "none")
        add("covered", el, `by ${nameOf(hit)}`);
      continue;
    }
    // Its middle answers, and what stands on the composer lies over its foot, at the end of the page where it stays so.
    const end = scroller(el, "y");
    if (foot && end && end.scrollTop + end.clientHeight >= end.scrollHeight - 2 && !el.closest(".chat-composer")) {
      const over = [0.2, 0.5, 0.8]
        .map((share) => at(box.left + box.width * share, box.bottom - box.height * 0.15))
        .find((one) => !!one && !mine(one) && !!one.closest(".chat-composer"));
      if (over) add("covered", el, `its foot, by ${nameOf(over)}`);
    }
    // 44 px, counting the room around it that answers to it too (a label, a padded ::after). Links inside a sentence are exempt.
    if (style(el).display === "inline" || el.closest(".md, .uic-canvas, pre")) continue;
    if (el.matches("input, textarea, select") && box.height >= 36) continue;
    if (box.width >= 43.5 && box.height >= 43.5) continue;
    const reach = (dx: number, dy: number) => {
      let far = 0;
      for (let step = 1; step <= 22; step++) {
        const x = midX + dx * step;
        const y = midY + dy * step;
        if (x < 0 || y < 0 || x > wideOf || y > tallOf) return 22; // the screen's edge: a thumb can't miss there
        const there = at(x, y);
        if (!there || !(el.contains(there) || label?.contains(there))) break;
        far = step;
      }
      return far;
    };
    const wide = reach(-1, 0) + reach(1, 0) + 1;
    const tall = reach(0, -1) + reach(0, 1) + 1;
    if (wide < 43 || tall < 43) {
      const pane = scroller(el, "y")?.getBoundingClientRect();
      if (pane && (midY - 22 < pane.top || midY + 22 > pane.bottom)) continue; // half scrolled away
      add("touch", el, `${wide}x${tall}`);
    }
  }
  // The room around a small target takes nothing from what is drawn beside it.
  const LAYER = "[role=dialog], [role=menu], [role=listbox], [data-bot-modal], aside, .chat-composer";
  const CONTROL = "button, a[href], input, textarea, select, [role=button], [role=switch], [role=tab], [role=option]";
  for (const el of live) {
    const box = el.getBoundingClientRect();
    const takers = new Map<Element, number>();
    let points = 0;
    for (const x of [0.06, 0.25, 0.5, 0.75, 0.94])
      for (const y of [0.08, 0.3, 0.5, 0.7, 0.92]) {
        const spot = [box.left + box.width * x, box.top + box.height * y] as const;
        const hit = at(...spot);
        if (!hit) continue;
        points++;
        const taker = hit.closest(CONTROL);
        if (!taker || taker.contains(el) || el.contains(taker)) continue;
        // A sheet, a bar or a menu that lies over a pane isn't beside what is in it.
        if (scroller(taker, "y") !== scroller(el, "y") || taker.closest(LAYER) !== el.closest(LAYER)) continue;
        const own = taker.getBoundingClientRect();
        const drawnThere = spot[0] >= own.left && spot[0] <= own.right && spot[1] >= own.top && spot[1] <= own.bottom;
        if (!drawnThere) takers.set(taker, (takers.get(taker) ?? 0) + 1);
      }
    for (const [taker, count] of takers)
      if (count / points > 0.12) {
        add("taken", el, `${Math.round((count / points) * 100)}% of it answers for "${words(taker).slice(0, 40)}"`);
        break;
      }
  }
  // A switch is wider than tall; one a rule for buttons stretched isn't.
  for (const el of live) {
    const box = el.getBoundingClientRect();
    if (el.getAttribute("role") === "switch" && box.height > box.width * 0.9)
      add("stretched", el, `${Math.round(box.width)}x${Math.round(box.height)}`);
  }
  // A short word in two halves, as "Kinbo/t": the column left for it is narrower than the word.
  const written = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = written.nextNode(); node; node = written.nextNode()) {
    const el = node.parentElement!;
    if (!/\p{L}{4}/u.test(node.textContent ?? "") || !shown(el) || style(el).fontFamily.includes("mono")) continue;
    for (const word of (node.textContent ?? "").matchAll(/(?<![^\s])\p{L}{4,14}(?![^\s.,:;!?…])/gu)) {
      const range = document.createRange();
      range.setStart(node, word.index);
      range.setEnd(node, word.index + word[0].length);
      // Past the last line of a name that ends in "…", what is broken isn't on view.
      const cut = [el, el.parentElement!, el.parentElement!.parentElement!].map((one) =>
        style(one).overflowY === "visible" ? Infinity : one.getBoundingClientRect().bottom,
      );
      const floor = Math.min(...cut);
      const lines = new Set(
        [...range.getClientRects()].filter((one) => one.top + one.height / 2 < floor).map((one) => Math.round(one.top)),
      );
      if (lines.size > 1) {
        add("broken-word", el, `"${word[0]}" on ${lines.size} lines`);
        break;
      }
    }
  }
  // An e-mail address in two halves, away from its "@" and its dots, where the piece would fit a line of its own.
  for (const { el } of texts)
    for (const node of el.childNodes) {
      if (node.nodeType !== 3 || el.closest(READ) || /auto|scroll/.test(style(el).overflowX)) continue;
      let block: Element = el;
      while (block.parentElement && /inline|contents/.test(style(block).display)) block = block.parentElement;
      const pieceOf = [...el.children].some((one) => one.tagName === "WBR"); // an address drawn in pieces, one node each
      for (const address of node.textContent!.matchAll(pieceOf ? /[\w@.+-]+/gu : /[\w.+-]+@[\w.-]+/gu))
        for (const piece of address[0].matchAll(/@?[^@.]+/gu)) {
          const range = document.createRange();
          range.setStart(node, address.index + piece.index);
          range.setEnd(node, address.index + piece.index + piece[0].length);
          const parts = [...range.getClientRects()].filter((one) => one.width > 1);
          const wide = parts.reduce((sum, one) => sum + one.width, 0);
          // Its block may be a narrow column that a phone could give more room.
          const room = Math.max(block.getBoundingClientRect().width, wideOf * 0.6);
          if (new Set(parts.map((one) => Math.round(one.top))).size > 1 && wide < room)
            add("broken-address", el, `"${piece[0]}"`);
        }
    }
  for (let i = 0; i < live.length; i++)
    for (let j = i + 1; j < live.length; j++) {
      const [a, b] = [live[i]!, live[j]!];
      if (a.contains(b) || b.contains(a)) continue;
      if (a.closest("[role=menu], [role=listbox]") !== b.closest("[role=menu], [role=listbox]")) continue; // a menu lies over
      const x = a.getBoundingClientRect();
      const y = b.getBoundingClientRect();
      const wide = Math.min(x.right, y.right) - Math.max(x.left, y.left);
      const tall = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
      if (wide < 4 || tall < 4) continue;
      const on = (el: Element, box: DOMRect) => {
        const hit = at(box.left + box.width / 2, box.top + box.height / 2);
        return !!hit && el.contains(hit);
      };
      if (!on(a, x) || !on(b, y) || scroller(a, "y") !== scroller(b, "y")) continue;
      if ([a, b].some((el) => /absolute|fixed|sticky/.test(style(el).position))) continue;
      add("overlap", a, `with "${words(b).slice(0, 40)}" ${Math.round(wide)}x${Math.round(tall)}`);
    }

  // Buttons that share a line: one height; and a wide one says its words in the middle.
  for (const el of live) {
    if (!el.matches("button, a, [role=button]") || !drawn(el) || !el.textContent!.trim()) continue;
    const box = el.getBoundingClientRect();
    if (box.height > 64) continue;
    const inFoot = el.closest(FOOT);
    const next = el.nextElementSibling;
    const mate = next && live.includes(next as HTMLElement) && next.textContent!.trim() && drawn(next) ? next : null;
    if (mate) {
      const other = mate.getBoundingClientRect();
      const together = Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > box.height / 2;
      if (together && other.height < 64 && Math.abs(other.height - box.height) > 2)
        add("uneven", el, `${Math.round(box.height)} beside ${Math.round(other.height)}`);
    }
    if (!inFoot && !el.matches("[data-pill]")) continue;
    const drawings = [...el.querySelectorAll("svg, img")].map((one) => one.getBoundingClientRect());
    const inside = [...linesOf(el), ...drawings.filter((one) => one.width > 0)]; // one that isn't shown has no place
    const lead = Math.min(...inside.map((one) => one.left)) - box.left;
    const tail = box.right - Math.max(...inside.map((one) => one.right));
    if (Math.abs(lead - tail) > 20) add("off-centre", el, `${Math.round(lead)} before, ${Math.round(tail)} after`);
  }
  // A control outside the card it belongs to.
  for (const el of live) {
    const box = el.getBoundingClientRect();
    const card = (function up(one: Element | null): Element | null {
      if (!one || one === document.body || /absolute|fixed/.test(style(one).position)) return null;
      return drawn(one) ? one : up(one.parentElement);
    })(el.parentElement);
    if (!card || slides(el) || /absolute|fixed/.test(style(el).position)) continue;
    const edge = card.getBoundingClientRect();
    if (box.right > edge.right + 1 || box.left < edge.left - 1)
      add("spill", el, `${Math.round(box.right - edge.right)} past ${nameOf(card)}`);
  }

  // 6. Cards: one that touches the screen's sides, and a row of tiles with a hole at its end.
  for (const el of document.querySelectorAll<HTMLElement>("body *")) {
    if (!shown(el)) continue;
    const box = el.getBoundingClientRect();
    if (
      box.width > wideOf * 0.6 &&
      box.height < tallOf * 0.6 &&
      box.height > 24 &&
      (box.left < 3 || box.right > wideOf - 3)
    )
      if (box.left < wideOf / 2 && drawn(el) && !slides(el) && !el.closest("[role=dialog][class*=sheet] > *"))
        if (style(el).position !== "fixed" && Number.parseFloat(style(el).borderBottomLeftRadius) >= 6)
          add("edge", el, `${Math.round(box.left)}..${Math.round(box.right)} of ${Math.round(wideOf)}`);
    if (style(el).display !== "grid" || el.childElementCount < 3) continue;
    const tiles = [...el.children].filter((one) => one.getBoundingClientRect().width > 1);
    if (!tiles.every((one) => drawn(one) || (one.firstElementChild && drawn(one.firstElementChild)))) continue;
    const boxes = tiles.map((one) => one.getBoundingClientRect());
    const rowOf = (top: number) => boxes.filter((one) => Math.abs(one.top - top) < 6);
    const first = rowOf(boxes[0]!.top);
    const last = rowOf(boxes.at(-1)!.top);
    if (first.length < 2 || boxes.length === first.length || first.length === last.length) continue;
    const free = Math.max(...boxes.map((one) => one.right)) - Math.max(...last.map((one) => one.right));
    if (free > boxes[0]!.width * 0.8) add("hole", el, `${last.length} in a row of ${first.length}`);
  }

  // 7. A list cut by its own edge with nothing that says it goes on: no fade, no line, no shadow.
  for (const pane of document.querySelectorAll<HTMLElement>("body *")) {
    if (
      !/auto|scroll/.test(style(pane).overflowY) ||
      pane.scrollHeight < pane.clientHeight + 8 ||
      pane.clientHeight < 110
    )
      continue;
    if (!shown(pane) || pane.matches("textarea, pre, .xterm *") || pane.closest(".md, pre, .uic-canvas")) continue;
    const box = pane.getBoundingClientRect();
    const middle = box.left + box.width / 2;
    if (!same(at(middle, box.top + box.height / 2), pane)) continue; // behind a sheet
    const look = style(pane);
    const line = (one: string, shadow: string) => Number.parseFloat(one) > 0 || shadow !== "none";
    /** A line, a shadow or a wash drawn at `y` by what sits there or by what holds it. */
    const marked = (y: number, side: "Top" | "Bottom") => {
      for (const one of document.elementsFromPoint(middle, y)) {
        const frame = style(one);
        const rect = one.getBoundingClientRect();
        const near = Math.abs((side === "Top" ? rect.top : rect.bottom) - y) < 5;
        if (
          near &&
          !one.contains(pane) &&
          line(side === "Top" ? frame.borderTopWidth : frame.borderBottomWidth, frame.boxShadow)
        )
          return true;
        if (
          !pane.contains(one) &&
          !one.contains(pane) &&
          rect.height < 160 &&
          (/gradient/.test(frame.backgroundImage) || frame.backdropFilter !== "none")
        )
          return true;
        for (const part of ["::before", "::after"])
          if (!one.contains(pane) && /gradient/.test(getComputedStyle(one, part).backgroundImage)) return true;
      }
      return false;
    };
    if (look.maskImage !== "none") continue;
    const above = pane.scrollTop > 6 && box.top > 4;
    if (above && !line(look.borderTopWidth, "none") && !marked(box.top - 1, "Bottom") && !marked(box.top + 3, "Bottom"))
      add("hard-cut", pane, "at the top", new DOMRect(box.x, box.y - 2, box.width, 4));
    const below = pane.scrollTop + pane.clientHeight < pane.scrollHeight - 6 && box.bottom < tallOf - 4;
    if (
      below &&
      !line(look.borderBottomWidth, "none") &&
      !marked(box.bottom + 1, "Top") &&
      !marked(box.bottom - 3, "Top")
    )
      add("hard-cut", pane, "at the bottom", new DOMRect(box.x, box.bottom - 2, box.width, 4));
  }
  // The foot of a dialog that isn't at its foot.
  for (const bar of document.querySelectorAll(FOOT)) {
    const sheet = bar.closest("[role=dialog]");
    if (!sheet || !shown(bar)) continue;
    const gap = sheet.getBoundingClientRect().bottom - bar.getBoundingClientRect().bottom;
    if (gap > 24 && sheet.scrollHeight <= sheet.clientHeight + 2)
      add("foot-floats", bar, `${Math.round(gap)} below it`);
  }

  // 8. What floats, past the window.
  for (const el of document.querySelectorAll(
    "[role=dialog], [role=menu], [role=listbox], [role=tooltip], .kin-popup, .kf-toast",
  )) {
    if (!shown(el)) continue;
    const box = el.getBoundingClientRect();
    if (box.left < -1 || box.top < -1 || box.right > wideOf + 1 || box.bottom > tallOf + 1)
      if (style(el).position === "fixed" || el.matches("[role=dialog]"))
        add(
          "window-edge",
          el,
          `${[box.left, box.top, box.right, box.bottom].map(Math.round).join(" ")} of ${Math.round(wideOf)}x${tallOf}`,
        );
  }
  return found;
}

/** What a finger could press here, each with what finds it again after a reload; `inside`: only in what floats on top. */
export function pressables(): Target[] {
  const layers = [...document.querySelectorAll("[role=dialog], [role=menu], [role=listbox], .kin-popup")].filter((el) =>
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
  );
  const root = layers.at(-1) ?? document;
  const count = new Map<string, number>();
  return [
    ...document.querySelectorAll<HTMLElement>(
      "button, [role=button], summary, [role=tab], [role=menuitem], [role=option], a[href^='?'], a[href^='/']",
    ),
  ].flatMap((el) => {
    const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 50);
    const look = `${el.className}|${name}`;
    const nth = count.get(look) ?? 0;
    count.set(look, nth + 1);
    if (!root.contains(el) || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
    if (el.matches(":disabled") || el.closest("[aria-hidden=true], [inert]")) return [];
    return [{ look, nth, name, kind: el.className.replace(/\s+/g, " ") }];
  });
}

export function press({ look, nth }: { look: string; nth: number }) {
  const el = [
    ...document.querySelectorAll<HTMLElement>(
      "button, [role=button], summary, [role=tab], [role=menuitem], [role=option], a[href^='?'], a[href^='/']",
    ),
  ].filter(
    (one) =>
      `${one.className}|${(one.getAttribute("aria-label") ?? one.textContent ?? "").trim().slice(0, 50)}` === look,
  )[nth];
  if (!el) return false;
  el.scrollIntoView({ block: "center" });
  el.focus({ preventScroll: true });
  const box = el.getBoundingClientRect();
  const point = { bubbles: true, cancelable: true, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
  el.dispatchEvent(new PointerEvent("pointerdown", { ...point, pointerType: "mouse" }));
  el.dispatchEvent(new PointerEvent("pointerup", { ...point, pointerType: "mouse" }));
  el.click();
  return true;
}

/** Scrolls what the screen scrolls (the tallest pane on top) by most of a screen; says if there was more to show. */
export function scrollOn(toTop: boolean) {
  const layer = [...document.querySelectorAll("[role=dialog]")]
    .filter((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
    .at(-1);
  const root = getComputedStyle(document.body).overflowY === "hidden" ? [] : [document.scrollingElement!];
  const panes = [...root, ...document.querySelectorAll<HTMLElement>("body *")].filter((el) => {
    if (layer && !layer.contains(el)) return false;
    return (
      el.scrollHeight > el.clientHeight + 8 &&
      el.clientHeight > 120 &&
      (el === document.scrollingElement || /auto|scroll/.test(getComputedStyle(el).overflowY)) &&
      el.checkVisibility()
    );
  });
  const pane = panes.toSorted((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0];
  if (!pane) return { moved: false, foot: true };
  const before = pane.scrollTop;
  pane.scrollTo({ top: toTop ? 0 : before + pane.clientHeight * 0.75, behavior: "instant" });
  return {
    moved: Math.abs(pane.scrollTop - before) > 4,
    foot: pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2,
  };
}

/** What this screen is made of, so two screens of the same pieces are pictured once. */
export function madeOf() {
  const names = new Set<string>();
  for (const el of document.querySelectorAll("body *")) {
    if (typeof el.className !== "string" || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      continue;
    const box = el.getBoundingClientRect();
    if (box.width < 2 || box.bottom < 0 || box.top > innerHeight) continue;
    names.add(`${el.tagName}.${el.className}`);
  }
  return [...names].toSorted().join("\n");
}
