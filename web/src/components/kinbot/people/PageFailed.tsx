// What a page a role opens says when the gateway doesn't answer.
import { t } from "../../../lib/i18n";
import { Pill } from "../../ui";
import { Empty } from "../finish";

/** The gateway didn't answer: nothing to show yet, and a way to ask again. */
export function PageFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="grid min-h-0 flex-1 place-items-center px-6" role="alert">
      <Empty
        mood="surprised"
        title={t("rolePage.loadFailed.title")}
        action={<Pill onClick={onRetry}>{t("rolePage.tryAgain")}</Pill>}
      >
        {t("rolePage.loadFailed.text")}
      </Empty>
    </div>
  );
}
