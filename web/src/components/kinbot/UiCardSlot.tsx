// (#204) Where a chat or a room puts a card a bot drew. The card itself (and json-render, which only it uses) loads when the
// first one is on screen; until then, and while the bot is still drawing, the place holds a skeleton. A card that fails to
// draw becomes one quiet line: a bad record in the history never takes the conversation down with it.
import { Component, lazy, Suspense, useState, type ComponentProps, type ReactNode } from "react";
import { ChevronDownIcon, LayoutGridIcon, TriangleAlertIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { useRuntimeWork } from "../../lib/runtimeApi";
import type { Entry } from "../../lib/transcript";
import { usePanelId } from "./RichCard";
import { ShimmerText, Skeleton } from "./Shimmer";
import type { UiCard as Card } from "./UiCard";

const LazyCard = lazy(() => import("./UiCard").then((module) => ({ default: module.UiCard })));
const LazyShow = lazy(() => import("./UiCard").then((module) => ({ default: module.UiShow })));

class UiBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <FailedLine errors={[]} /> : this.props.children;
  }
}

export function UiCardSlot(props: ComponentProps<typeof Card>) {
  return (
    <UiBoundary>
      <Suspense fallback={<UiDrawing />}>
        <LazyCard {...props} />
      </Suspense>
    </UiBoundary>
  );
}

/** (#307) A card on the dashboard: only to look at. Until json-render is here, `fallback` holds its place. */
export function UiShowSlot({ spec, fallback }: { spec: ComponentProps<typeof LazyShow>["spec"]; fallback: ReactNode }) {
  return (
    <UiBoundary>
      <Suspense fallback={fallback}>
        <LazyShow spec={spec} />
      </Suspense>
    </UiBoundary>
  );
}

/** While the call is still being made: a line, and a skeleton in a card's shape, so little jumps when the card arrives. */
export function UiDrawing() {
  return (
    <div className="uic-drawing" role="status" aria-label={t("ui.drawingLabel")} data-ui-phase="drawing">
      <p className="uic-drawing-row">
        <span className="uic-drawing-icon" aria-hidden="true">
          <LayoutGridIcon size={14} />
        </span>
        <ShimmerText>{t("ui.drawing")}</ShimmerText>
      </p>
      <div className="rich-card uic-skeleton shimmer-container" aria-hidden="true">
        <div className="uic-skeleton-head">
          <Skeleton width={38} height={38} radius={12} />
          <div>
            <Skeleton width={150} height={9} />
            <Skeleton width={96} height={7} />
          </div>
        </div>
        <div className="uic-skeleton-body">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} width="100%" height={110} radius={14} />
          ))}
        </div>
        <div className="uic-skeleton-foot">
          <Skeleton width={110} height={8} />
          <Skeleton width={96} height={34} radius={10} />
        </div>
      </div>
    </div>
  );
}

/** A spec the gateway (or this page) refused: one quiet line, red, with what the bot got back one click away. */
export function UiFailed({ entry, threadId }: { entry: Extract<Entry, { kind: "ui-failed" }>; threadId: string }) {
  const work = useRuntimeWork(threadId);
  const retrying = work.runs.some(
    (run) => run.id === entry.runId && ["running", "starting", "preparing", "waiting"].includes(run.status),
  );
  return <FailedLine errors={entry.errors} retrying={retrying} />;
}

function FailedLine({ errors, retrying }: { errors: string[]; retrying?: boolean }) {
  const [open, setOpen] = useState(false);
  const panel = usePanelId();
  return (
    <div className="uic-failed" data-ui-phase="failed-spec">
      <button
        type="button"
        className="uic-failed-row"
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        disabled={errors.length === 0}
        onClick={() => setOpen((value) => !value)}
      >
        <TriangleAlertIcon size={15} aria-hidden="true" />
        <span className="uic-failed-title">{t("ui.failed")}</span>
        {retrying && <span className="uic-failed-aside">{t("ui.failedRetry")}</span>}
        {errors.length > 0 && (
          <ChevronDownIcon size={14} aria-hidden="true" className="uic-more-caret" data-open={open ? "" : undefined} />
        )}
      </button>
      {open && (
        <div id={panel} className="uic-failed-detail">
          <p>{t("ui.failedDetails")}</p>
          <ul>
            {errors.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
