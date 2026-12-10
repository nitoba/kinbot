// The app's form controls (components/kinbot/Checkbox, Select, Slider, NumberField, DateField, Suggest), driven
// the way a person does: the real components mounted in happy-dom, the keys pressed on the focused element. What each
// one promises is its role and aria state, the keys it answers, the value it reports and the format of that value.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("controls", (path) =>
  [
    `export { useState } from "react";`,
    `export { Checkbox, Radio } from ${path("components/kinbot/Checkbox.tsx")};`,
    `export { Select, typeAheadIndex } from ${path("components/kinbot/Select.tsx")};`,
    `export { Slider } from ${path("components/kinbot/Slider.tsx")};`,
    `export { NumberField, stepNumber } from ${path("components/kinbot/NumberField.tsx")};`,
    `export { DatePicker, TimeField, DateTimeField } from ${path("components/kinbot/DateField.tsx")};`,
    `export { Suggest, matchSuggestions } from ${path("components/kinbot/Suggest.tsx")};`,
    `export { placePopup } from ${path("components/kinbot/Popup.tsx")};`,
  ].join("\n"),
);
const { h, click, typeInto, window, act, flush, unmount, mount } = env;
const {
  useState,
  Checkbox,
  Radio,
  Select,
  typeAheadIndex,
  Slider,
  NumberField,
  stepNumber,
  DatePicker,
  TimeField,
  DateTimeField,
  Suggest,
  matchSuggestions,
  placePopup,
} = env.mod as any;
const css = await readFile(new URL("../src/controls.css", import.meta.url), "utf8");
after(() => env.close());
afterEach(() => unmount());

const key = async (el: Element | null, name: string, init: Record<string, unknown> = {}) => {
  assert.ok(el, "the element exists");
  await act(async () => {
    el.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }));
    await flush();
  });
};
const q = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const focused = () => document.activeElement;

/** A control with state, so a click really changes what it shows. */
const stateful = (initial: unknown, render: (value: any, set: (next: any) => void) => unknown) =>
  function Harness() {
    const [value, set] = useState(initial);
    return render(value, set);
  };

test("Checkbox keeps a real checkbox under a drawn box: label, checked state and click all work", async () => {
  const seen: boolean[] = [];
  const Box = stateful(false, (on, set) =>
    h(
      "label",
      null,
      h(Checkbox, { checked: on, onChange: (e: any) => (seen.push(e.target.checked), set(e.target.checked)) }),
      "Agree",
    ),
  );
  await mount(h(Box));
  const input = q<HTMLInputElement>('input[type="checkbox"]')!;
  assert.ok(input, "a real input");
  assert.ok(!input.checked);
  assert.ok(
    q(".kin-check .kin-check-box")?.getAttribute("aria-hidden") === "true",
    "the drawn box is hidden from a screen reader",
  );
  await click(input);
  assert.ok(input.checked);
  await click(q("label")); // the label toggles it too
  assert.ok(!input.checked);
  assert.deepEqual(seen, [true, false]);
});

test("a disabled Checkbox doesn't toggle and says so", async () => {
  let changes = 0;
  await mount(h(Checkbox, { checked: false, disabled: true, onChange: () => changes++, "aria-label": "Locked" }));
  const input = q<HTMLInputElement>("input")!;
  assert.ok(input.disabled);
  await click(input);
  assert.ok(changes === 0);
  assert.match(
    css,
    /\.kin-check:has\(> input:disabled\)\s*\{\s*opacity: 0\.45/,
    "disabled is 45 % like the rest of the app",
  );
});

test("Radio is a real radio: choosing one unchecks its group's other", async () => {
  const Group = stateful("a", (value, set) =>
    h(
      "div",
      { role: "radiogroup", "aria-label": "Pick" },
      ["a", "b"].map((id) =>
        h(Radio, {
          key: id,
          name: "pick",
          value: id,
          "aria-label": id,
          checked: value === id,
          onChange: () => set(id),
        }),
      ),
    ),
  );
  await mount(h(Group));
  const [a, b] = all('input[type="radio"]') as HTMLInputElement[];
  assert.ok(a.checked && !b.checked);
  assert.ok(a.name === "pick" && b.name === "pick");
  await click(b);
  assert.ok(!a.checked && b.checked);
  assert.ok(q(".kin-radio"), "round and with a dot");
});

const fruit = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" },
  { value: "cherry", label: "Cherry", disabled: true },
  { value: "date", label: "Date" },
];
const Picker = (props: Record<string, unknown> = {}, seen: string[] = []) =>
  stateful("apple", (value, set) =>
    h(Select, {
      value,
      onChange: (next: string) => (seen.push(next), set(next)),
      options: fruit,
      "aria-label": "Fruit",
      ...props,
    }),
  );
const trigger = () => q<HTMLButtonElement>('[role="combobox"]')!;
const listbox = () => q('[role="listbox"]');
const options = () => all('[role="option"]');

test("Select: a combobox that shows the chosen label and opens a labelled listbox", async () => {
  await mount(h(Picker()));
  assert.ok(trigger().getAttribute("aria-label") === "Fruit");
  assert.ok(trigger().getAttribute("aria-haspopup") === "listbox");
  assert.ok(trigger().getAttribute("aria-expanded") === "false");
  assert.ok(trigger().textContent === "Apple");
  assert.ok(!listbox());
  await click(trigger());
  assert.ok(trigger().getAttribute("aria-expanded") === "true");
  assert.ok(listbox()?.getAttribute("aria-label") === "Fruit");
  assert.deepEqual(
    options().map((o) => o.textContent),
    ["Apple", "Banana", "Cherry", "Date"],
  );
  assert.deepEqual(
    options().map((o) => o.getAttribute("aria-selected")),
    ["true", "false", "false", "false"],
  );
  assert.ok(trigger().getAttribute("aria-controls") === listbox()!.id);
  assert.ok(options()[2].getAttribute("aria-disabled") === "true");
});

test("Select: arrows move the marked option, skip the disabled one, Enter chooses and the focus stays on the trigger", async () => {
  const seen: string[] = [];
  await mount(h(Picker({}, seen)));
  trigger().focus();
  await key(trigger(), "ArrowDown"); // opens on the chosen option
  assert.ok(listbox());
  const active = () => document.getElementById(trigger().getAttribute("aria-activedescendant") ?? "")?.textContent;
  assert.ok(active() === "Apple");
  await key(trigger(), "ArrowDown");
  assert.ok(active() === "Banana");
  await key(trigger(), "ArrowDown");
  assert.ok(active() === "Date", "Cherry is disabled");
  await key(trigger(), "ArrowDown");
  assert.ok(active() === "Date", "no wrap past the last one");
  await key(trigger(), "Home");
  assert.ok(active() === "Apple");
  await key(trigger(), "End");
  assert.ok(active() === "Date");
  await key(trigger(), "ArrowUp");
  assert.ok(active() === "Banana");
  await key(trigger(), "Enter");
  assert.deepEqual(seen, ["banana"]);
  assert.ok(!listbox(), "closed");
  assert.ok(trigger().textContent === "Banana");
  assert.ok(focused() === trigger(), "the focus never left the trigger");
});

test("Select: Escape closes without a change; Space chooses; a click on an option chooses; Tab and an outside press close", async () => {
  const seen: string[] = [];
  await mount(h(Picker({}, seen)));
  trigger().focus();
  await key(trigger(), " ");
  assert.ok(listbox());
  await key(trigger(), "ArrowDown");
  await key(trigger(), "Escape");
  assert.ok(!listbox());
  assert.deepEqual(seen, []);
  await key(trigger(), "Enter");
  await key(trigger(), "ArrowDown");
  await key(trigger(), " ");
  assert.deepEqual(seen, ["banana"]);
  await click(trigger());
  await click(options()[3]);
  assert.deepEqual(seen, ["banana", "date"]);
  await click(trigger());
  await key(trigger(), "Tab");
  assert.ok(!listbox(), "Tab closes");
  await click(trigger());
  assert.ok(listbox());
  await act(async () => {
    document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    await flush();
  });
  assert.ok(!listbox(), "a press outside closes");
  await click(trigger());
  await click(options()[2]); // the disabled one
  assert.ok(listbox(), "a disabled option can't be chosen");
  assert.deepEqual(seen, ["banana", "date"]);
});

test("Select: typing letters jumps to the option, open or closed, and the same letter cycles", async () => {
  const seen: string[] = [];
  await mount(h(Picker({}, seen)));
  trigger().focus();
  await key(trigger(), "b"); // closed: chooses straight away, as a <select> does
  assert.deepEqual(seen, ["banana"]);
  await key(trigger(), "Enter");
  await new Promise((resolve) => setTimeout(resolve, 750)); // a pause: the letters typed before it are forgotten
  await key(trigger(), "d");
  const active = () => document.getElementById(trigger().getAttribute("aria-activedescendant") ?? "")?.textContent;
  assert.ok(active() === "Date");
  assert.ok(typeAheadIndex(fruit, "b", 0) === 1);
  assert.ok(typeAheadIndex(fruit, "ch", 0) === -1, "Cherry is disabled");
  assert.ok(
    typeAheadIndex(
      [
        { value: "a1", label: "Ant" },
        { value: "a2", label: "Ape" },
      ],
      "a",
      0,
    ) === 1,
    "the same letter goes on to the next",
  );
  assert.ok(typeAheadIndex(fruit, "z", 0) === -1);
});

test("Select: a disabled one never opens, an unknown value shows the placeholder, and the box comes from the caller", async () => {
  await mount(
    h(Select, {
      value: "?",
      onChange() {},
      options: fruit,
      placeholder: "Pick one",
      disabled: true,
      className: "h-9 rounded-xl border",
      "aria-label": "F",
    }),
  );
  assert.ok(trigger().textContent === "Pick one");
  assert.ok(trigger().disabled);
  assert.ok(trigger().className.includes("h-9 rounded-xl border"));
  await click(trigger());
  assert.ok(!listbox());
});

test("Select: the list opens in <body>, so a dialog's edge can't clip it, and its clicks don't reach the row around it", async () => {
  let rowClicks = 0;
  await mount(h("div", { onClick: () => rowClicks++ }, h(Picker())));
  await click(trigger());
  assert.ok(document.body.querySelector(":scope > .kin-popup"), "a child of <body>");
  const before = rowClicks;
  await click(options()[1]);
  assert.ok(rowClicks === before, "choosing didn't click the row");
});

const box = (top: number) => ({ left: 20, right: 220, top, bottom: top + 36, width: 200 });

test("Popup placement: below when it fits, above when the room below is small, kept inside the screen", () => {
  const view = { width: 400, height: 600 };
  const size = { width: 200, height: 200 };
  const below = placePopup(box(100), size, view);
  assert.ok(!below.up && below.top === 142);
  const above = placePopup(box(540), size, view);
  assert.ok(above.up && above.top < 540);
  const edge = placePopup(
    { left: 380, right: 400, top: 100, bottom: 130, width: 20 },
    { width: 160, height: 100 },
    view,
  );
  assert.ok(edge.left + 160 <= 400 - 8, "inside the right edge");
});

test("Slider is a real range input, and its filled part follows the value", async () => {
  const seen: number[] = [];
  const S = stateful(2.5, (value, set) =>
    h(Slider, {
      "aria-label": "Zoom",
      min: 1,
      max: 4,
      step: 0.5,
      value,
      onChange: (e: any) => (seen.push(Number(e.target.value)), set(Number(e.target.value))),
    }),
  );
  await mount(h(S));
  const input = q<HTMLInputElement>('input[type="range"]')!;
  assert.ok(input.getAttribute("aria-label") === "Zoom");
  assert.ok(input.className.includes("kin-range"));
  assert.ok(input.style.getPropertyValue("--kin-fill") === "50%");
  await typeInto(input, "4");
  assert.deepEqual(seen, [4]);
  assert.ok(input.style.getPropertyValue("--kin-fill") === "100%");
  assert.match(css, /\.kin-range::-webkit-slider-thumb/);
  assert.match(css, /\.kin-range::-moz-range-thumb/);
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-f]{3,8}\b|rgb\((?!0 0 0)/i, "no hard-coded colour");
});

test("stepNumber steps inside min and max, and starts a blank field at its edge", () => {
  assert.ok(stepNumber("10", 1, 1, 0, 20) === "11");
  assert.ok(stepNumber("10", -1, 5, 0, 20) === "5");
  assert.ok(stepNumber("20", 1, 1, 0, 20) === "20");
  assert.ok(stepNumber("0", -1, 1, 0, 20) === "0");
  assert.ok(stepNumber("", 1, 1, 1024, 65535) === "1024");
  assert.ok(stepNumber("", -1, 1, 1024, 65535) === "65535");
  assert.ok(stepNumber("abc", 1, 2) === "0", "text that is no number starts from the edge");
});

test("NumberField keeps a number input, hides the browser's arrows and steps with its own buttons", async () => {
  const seen: string[] = [];
  const N = stateful("3781", (value, set) =>
    h(NumberField, {
      "aria-label": "Port",
      min: 1024,
      max: 3783,
      value,
      onValue: (next: string) => (seen.push(next), set(next)),
    }),
  );
  await mount(h(N));
  const input = q<HTMLInputElement>('input[type="number"]')!;
  assert.ok(input.getAttribute("aria-label") === "Port");
  assert.ok(input.getAttribute("min") === "1024" && input.getAttribute("max") === "3783");
  await click(q('button[aria-label="Increase"]'));
  await click(q('button[aria-label="Increase"]'));
  await click(q('button[aria-label="Increase"]'));
  assert.deepEqual(seen, ["3782", "3783", "3783"], "stops at max");
  await click(q('button[aria-label="Decrease"]'));
  assert.ok(input.value === "3782");
  await typeInto(input, "4000");
  assert.ok(seen.at(-1) === "4000");
  assert.ok(
    all(".kin-number-step").every((b) => b.getAttribute("tabindex") === "-1"),
    "the arrow keys already step the field",
  );
  assert.match(css, /\.kin-number-input\s*\{[^}]*appearance: textfield/);
  assert.match(css, /::-webkit-inner-spin-button/);
});

const gridDays = () => all('[role="grid"] [data-date]');
const dayButton = (date: string) => q<HTMLButtonElement>(`[role="grid"] [data-date="${date}"]`)!;
const pad = (n: number) => String(n).padStart(2, "0");

test("DatePicker: shows the date in the locale, opens a month grid with the chosen day marked", async () => {
  await mount(h(DatePicker, { value: "2026-12-07", onChange() {}, "aria-label": "Due date" }));
  const button = q<HTMLButtonElement>('button[aria-label="Due date"]')!;
  assert.match(button.textContent!, /Dec/);
  assert.match(button.textContent!, /2026/);
  assert.ok(button.getAttribute("aria-haspopup") === "dialog");
  await click(button);
  assert.ok(q('[role="dialog"][aria-label="Choose a date"]'));
  assert.match(q('[role="grid"]')!.parentElement!.textContent!, /December 2026/);
  assert.ok(gridDays().length === 42, "six weeks");
  assert.ok(dayButton("2026-12-07").getAttribute("data-selected") === "true");
  assert.ok(dayButton("2026-12-07").getAttribute("tabindex") === "0", "the chosen day is the one in the tab order");
  assert.ok(all('[role="columnheader"]').length === 7);
});

test("DatePicker: a click on a day reports YYYY-MM-DD and closes; the focus goes back to the field", async () => {
  const seen: string[] = [];
  await mount(
    h(DatePicker, { value: "", placeholder: "Not set", onChange: (v: string) => seen.push(v), "aria-label": "Due" }),
  );
  const button = q<HTMLButtonElement>('button[aria-label="Due"]')!;
  assert.ok(button.textContent === "Not set");
  await click(button);
  const today = new Date();
  await click(dayButton(`${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`));
  assert.deepEqual(seen, [`${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`]);
  assert.ok(!q('[role="grid"]'));
  assert.ok(focused() === button);
});

test("DatePicker: arrows move by day and week, PageDown by month, Enter chooses, Escape closes", async () => {
  const seen: string[] = [];
  await mount(h(DatePicker, { value: "2026-12-07", onChange: (v: string) => seen.push(v), "aria-label": "Due" }));
  await click(q('button[aria-label="Due"]'));
  const start = dayButton("2026-12-07");
  assert.ok(focused() === start, "the calendar opens with the focus on the chosen day, where the arrows work");
  await key(start, "ArrowRight");
  assert.ok(focused() === dayButton("2026-12-08"));
  await key(focused(), "ArrowDown");
  assert.ok(focused() === dayButton("2026-12-15"));
  await key(focused(), "ArrowLeft");
  assert.ok(focused() === dayButton("2026-12-14"));
  await key(focused(), "ArrowUp");
  assert.ok(focused() === dayButton("2026-12-07"));
  await key(focused(), "PageDown");
  assert.match(q('[role="grid"]')!.parentElement!.textContent!, /January 2027/);
  assert.ok(focused() === dayButton("2027-01-07"), "the same day of the next month");
  await key(focused(), "PageUp");
  assert.ok(focused() === dayButton("2026-12-07"));
  await click(q('button[aria-label="Next month"]'));
  assert.match(q('[role="grid"]')!.parentElement!.textContent!, /January 2027/);
  await key(q('[role="dialog"]'), "Escape");
  assert.ok(!q('[role="grid"]'), "Escape closes");
  assert.deepEqual(seen, []);
});

test("DatePicker: Today and Clear", async () => {
  const seen: string[] = [];
  await mount(h(DatePicker, { value: "2026-12-07", onChange: (v: string) => seen.push(v), "aria-label": "Due" }));
  await click(q('button[aria-label="Due"]'));
  await click(all("button").find((b) => b.textContent === "Clear")!);
  assert.deepEqual(seen, [""]);
  await click(q('button[aria-label="Due"]'));
  await click(all("button").find((b) => b.textContent === "Today")!);
  const today = new Date();
  assert.ok(seen[1] === `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`);
  await mount(h(DatePicker, { value: "", onChange() {}, clearable: true, "aria-label": "Empty" }));
  await click(q('button[aria-label="Empty"]'));
  assert.ok(!all("button").some((b) => b.textContent === "Clear"), "nothing to clear");
});

const timeInput = () => q<HTMLInputElement>('input[aria-label="Time"]')!;

test("TimeField: typing a whole time reports HH:mm, a partial one reports '', blur tidies the text", async () => {
  const seen: string[] = [];
  const T = stateful("", (value, set) => h(TimeField, { value, onChange: (v: string) => (seen.push(v), set(v)) }));
  await mount(h(T));
  assert.ok(timeInput().getAttribute("inputmode") === "numeric");
  await typeInto(timeInput(), "7");
  assert.ok(seen.at(-1) === "", "not a time yet");
  assert.ok(timeInput().value === "7", "what is being typed is kept");
  await typeInto(timeInput(), "7:30");
  assert.ok(seen.at(-1) === "07:30");
  await act(async () => {
    timeInput().dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
    await flush();
  });
  assert.ok(timeInput().value === "7:30", "read as 7:30");
  await typeInto(timeInput(), "25:00");
  assert.ok(seen.at(-1) === "", "there is no 25 o'clock");
});

test("TimeField: ArrowUp and ArrowDown step a minute (an hour with Shift) and wrap at midnight", async () => {
  const seen: string[] = [];
  const T = stateful("23:59", (value, set) => h(TimeField, { value, onChange: (v: string) => (seen.push(v), set(v)) }));
  await mount(h(T));
  await key(timeInput(), "ArrowUp");
  assert.ok(seen.at(-1) === "00:00");
  await key(timeInput(), "ArrowDown");
  assert.ok(seen.at(-1) === "23:59");
  await key(timeInput(), "ArrowDown", { shiftKey: true });
  assert.ok(seen.at(-1) === "22:59");
});

test("DatePicker: Tab keeps the focus inside the calendar, so Today and Clear stay reachable", async () => {
  await mount(h(DatePicker, { value: "2026-12-07", onChange: () => {}, "aria-label": "Due", clearable: true }));
  await click(q('button[aria-label="Due"]'));
  const dialog = q('[role="dialog"][aria-label="Choose a date"]')!;
  const inside = [...dialog.querySelectorAll<HTMLButtonElement>("button")].filter(
    (b) => b.tabIndex >= 0 && !b.disabled,
  );
  inside.at(-1)!.focus();
  await key(inside.at(-1)!, "Tab");
  assert.ok(q('[role="grid"]'), "Tab does not close the calendar");
  assert.ok(focused() === inside[0], "Tab from the last control wraps to the first");
  await key(inside[0], "Tab", { shiftKey: true });
  assert.ok(focused() === inside.at(-1), "Shift+Tab from the first wraps to the last");
});

test("TimeField: Escape closes the clock and gives the focus back to the button that opened it", async () => {
  const T = stateful("07:30", (value, set) => h(TimeField, { value, onChange: (v: string) => set(v) }));
  await mount(h(T));
  await click(q('button[aria-label="Pick a time"]'));
  const option = q('[role="listbox"][aria-label="Hours"] [role="option"]')!;
  (option as HTMLElement).focus();
  await key(option, "Escape");
  assert.ok(!q('[role="listbox"][aria-label="Hours"]'));
  assert.ok(
    focused() === q('button[aria-label="Pick a time"]'),
    "the focus is back on the clock button, not lost in <body>",
  );
});

test("TimeField: the clock opens an hours and a minutes list that set the value", async () => {
  const seen: string[] = [];
  const T = stateful("07:30", (value, set) => h(TimeField, { value, onChange: (v: string) => (seen.push(v), set(v)) }));
  await mount(h(T));
  await click(q('button[aria-label="Pick a time"]'));
  const hours = q('[role="listbox"][aria-label="Hours"]')!;
  const minutes = q('[role="listbox"][aria-label="Minutes"]')!;
  assert.ok(hours.querySelectorAll('[role="option"]').length === 24);
  assert.ok(minutes.querySelectorAll('[role="option"]').length === 60);
  assert.ok(hours.querySelector('[aria-selected="true"]')?.textContent === "07");
  await click([...hours.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === "18")!);
  assert.ok(seen.at(-1) === "18:30");
  await click([...minutes.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === "05")!);
  assert.ok(seen.at(-1) === "18:05");
  assert.ok(timeInput().value === "18:05");
  await click(all("button").find((b) => b.textContent === "Done")!);
  assert.ok(!q('[role="listbox"][aria-label="Hours"]'));
});

test("DateTimeField reports YYYY-MM-DDTHH:mm only when both halves are set", async () => {
  const seen: string[] = [];
  const D = stateful("", (value, set) => h(DateTimeField, { value, onChange: (v: string) => (seen.push(v), set(v)) }));
  await mount(h(D));
  assert.ok(q('[role="group"][aria-label="Date and time"]'));
  await click(q('button[aria-label="Date"]'));
  await click(
    dayButton("2026-12-07").isConnected
      ? dayButton("2026-12-07")
      : all('[role="grid"] [data-date]').find((d) => d.dataset.outside === undefined)!,
  );
  const chosen = q<HTMLButtonElement>('button[aria-label="Date"]')!.getAttribute("data-value")!;
  assert.match(chosen, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(seen.at(-1) === "", "a date alone is not a value yet");
  await typeInto(timeInput(), "08:30");
  assert.ok(seen.at(-1) === `${chosen}T08:30`);
  assert.ok(q('[role="group"]')!.getAttribute("data-value") === `${chosen}T08:30`);
  await typeInto(timeInput(), "");
  assert.ok(seen.at(-1) === "");
  assert.ok(
    q<HTMLButtonElement>('button[aria-label="Date"]')!.getAttribute("data-value") === chosen,
    "the date stays while the time is retyped",
  );
});

test("Suggest: a text field with a listbox of matches; arrows and Enter take one, Escape closes", async () => {
  const seen: string[] = [];
  const S = stateful("", (value, set) =>
    h(Suggest, {
      value,
      onValue: (v: string) => (seen.push(v), set(v)),
      suggestions: ["Backend", "Billing", "Frontend"],
      "aria-label": "Area",
    }),
  );
  await mount(h(S));
  const input = q<HTMLInputElement>('input[aria-label="Area"]')!;
  assert.ok(input.getAttribute("role") === "combobox");
  await act(async () => {
    input.focus();
    await flush();
  });
  assert.deepEqual(
    options().map((o) => o.textContent),
    ["Backend", "Billing", "Frontend"],
  );
  await typeInto(input, "b");
  assert.deepEqual(
    options().map((o) => o.textContent),
    ["Backend", "Billing"],
  );
  await key(input, "ArrowDown");
  await key(input, "ArrowDown");
  assert.ok(input.getAttribute("aria-activedescendant") === options()[1].id);
  await key(input, "Enter");
  assert.ok(seen.at(-1) === "Billing");
  assert.ok(!listbox(), "taking one closes the list");
  await typeInto(input, "end");
  assert.deepEqual(
    options().map((o) => o.textContent),
    ["Backend", "Frontend"],
    "contains, not only starts with",
  );
  await key(input, "Escape");
  assert.ok(!listbox());
  assert.deepEqual(matchSuggestions(["Backend"], "backend"), [], "the exact text is not suggested back");
});

test("the controls are drawn from tokens, move on every state and respect reduced motion", () => {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(code, /#[0-9a-fA-F]{3,8}\b/, "no hard-coded hex colour");
  assert.doesNotMatch(code, /\b(?:rgb|hsl)a?\((?!0 0 0)/, "no hard-coded colour but the thumb's black shadow");
  assert.match(code, /var\(--motion-fast\)/);
  assert.match(code, /var\(--ease-kin\)/);
  assert.doesNotMatch(code, /\d+ms/, "durations come from --motion-*, which reduced motion zeroes");
  assert.match(
    code,
    /\.kin-check > input:focus-visible \+ \.kin-check-box\s*\{[^}]*outline: 2px solid var\(--focus\)/,
    "the app's focus ring",
  );
  for (const press of [
    ".kin-check > input:not(:disabled):active",
    ".kin-calendar-day:active",
    ".kin-select:not(:disabled):active",
  ]) {
    assert.ok(code.includes(press), `${press} presses`);
  }
});
