// One row of tabs with a single pill under the chosen one. The pill slides to the next tab (transform and width
// only, lists.css) and a count that changes pops. Used by Needs you ("All 6 · Approvals 3 · …"); the arrow keys
// move between the tabs, the chosen tab is the only one in the tab order.
import { ScrollStrip } from "./ScrollStrip";
import { clsx } from "clsx";
import { useLayoutEffect, useRef, useState } from "react";

export type SegmentedItem<T extends string> = { id: T; label: string; count?: number };

export function Segmented<T extends string>({
  items,
  value,
  onChange,
  label,
  className,
}: {
  items: readonly SegmentedItem<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  className?: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ x: number; w: number } | null>(null);
  // The pill is laid out from the real tab, so it follows any label, count or width (each tab is watched for size). The
  // first placement has no slide: there was no pill before it.
  useLayoutEffect(() => {
    const element = row.current;
    if (!element || !items.length) return;
    const measure = () => {
      const tab = element.querySelector<HTMLElement>(`[role="tab"][data-id="${value}"]`);
      if (!tab) return;
      setBox((current) =>
        current && current.x === tab.offsetLeft && current.w === tab.offsetWidth
          ? current
          : { x: tab.offsetLeft, w: tab.offsetWidth },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const tab of element.querySelectorAll('[role="tab"]')) observer.observe(tab);
    return () => observer.disconnect();
  }, [value, items.length]);

  const move = (event: React.KeyboardEvent, index: number) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = items[(index + step + items.length) % items.length];
    onChange(next.id);
    row.current?.querySelector<HTMLElement>(`[data-id="${next.id}"]`)?.focus();
  };

  return (
    // Tabs that don't fit scroll sideways instead of cutting a label.
    <ScrollStrip outer={className}>
      <div
        ref={row}
        role="tablist"
        aria-label={label}
        className="kin-seg relative flex flex-1 rounded-[10px] bg-fill-1 p-0.5"
      >
        {box && (
          <span
            aria-hidden="true"
            className="kin-seg-pill pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-lg bg-active"
            style={{ width: box.w, transform: `translateX(${box.x}px)` }}
          />
        )}
        {items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            data-id={item.id}
            aria-selected={value === item.id}
            tabIndex={value === item.id ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={(event) => move(event, index)}
            className={clsx(
              "relative flex min-h-8 flex-1 items-center justify-center gap-1 rounded-lg px-1.5 text-[12.5px] whitespace-nowrap max-sm:min-h-11",
              value === item.id ? "text-fg" : "text-muted hover:text-fg",
            )}
          >
            {item.label}
            {item.count !== undefined && (
              <span
                key={item.count}
                data-zero={item.count === 0 || undefined}
                className="kin-count tabular text-[11.5px] opacity-70"
              >
                {item.count}
              </span>
            )}
          </button>
        ))}
      </div>
    </ScrollStrip>
  );
}
