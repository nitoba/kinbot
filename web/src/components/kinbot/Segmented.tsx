// One row of tabs with a single pill under the chosen one. The pill slides to the next tab (transform and width
// only, lists.css) and a count that changes pops. Used by Needs you ("All 6 · Approvals 3 · …"); the arrow keys
// move between the tabs, the chosen tab is the only one in the tab order.
import { ScrollStrip } from "./ScrollStrip";
import { clsx } from "clsx";
import { useRef } from "react";
import { useThumb } from "./finish/useThumb";

export type SegmentedItem<T extends string> = { id: T; label: string; count?: number; icon?: React.ReactNode };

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
  const box = useThumb(row, value, items.length);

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
      <div ref={row} role="tablist" aria-label={label} className="kin-seg kf-seg flex flex-1">
        {box && <span aria-hidden="true" className="kin-seg-pill kf-seg-thumb" style={box} />}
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
              "kf-seg-item min-h-8 px-1.5 text-[12.5px] whitespace-nowrap max-sm:min-h-11",
              value === item.id ? "text-fg" : "text-muted hover:text-fg",
            )}
          >
            {item.icon && (
              <span aria-hidden="true" className="inline-flex">
                {item.icon}
              </span>
            )}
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
