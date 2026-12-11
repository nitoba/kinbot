// What is on screen before the app is: Kinbot on its hill, awake and waiting for the gateway; and, when the gateway doesn't
// answer, the same place with the way out. The words show only after a moment, so a fast start never flashes them.
import { useEffect, useState } from "react";
import { t } from "../../lib/i18n";
import { Pill } from "../ui";
import { KinbotMark } from "./KinbotMark";
import { Scene } from "./Scene";
import { ShimmerText } from "./Shimmer";

const kinbot = (mood: "curious" | "sad") => (
  <KinbotMark size={118} mood={mood} state={mood === "sad" ? "down" : "working"} follow />
);

/** The app opens in two steps (the gateway, then the bot), and Kinbot comes up the hill only for the first. */
let here = false;

export function BootScreen({ words = t("app.loading") }: { words?: string }) {
  const [again] = useState(here);
  useEffect(() => {
    here = true;
  }, []);
  return (
    <div className="kin-boot" data-again={again ? "" : undefined}>
      <Scene bots={[]} mood="idle" guest={kinbot("curious")} />
      <p role="status" className="kin-boot-words">
        <ShimmerText>{words}</ShimmerText>
      </p>
    </div>
  );
}

export function BootFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="kin-boot">
      <Scene bots={[]} mood="sleeping" guest={kinbot("sad")} />
      <div className="kin-boot-card kf-card">
        <h1 className="kin-scene-title">{t("app.loadFailed")}</h1>
        <p role="alert" className="kin-scene-text">
          {t("app.checkConnection")}
        </p>
        <Pill className="mt-5 h-10 w-full text-[14px]" onClick={onRetry}>
          {t("words.tryAgain")}
        </Pill>
        <a
          href={`${location.pathname}${location.search}`}
          className="mt-3 text-[13.5px] text-muted underline-offset-2 hover:text-fg hover:underline"
        >
          {t("app.reload")}
        </a>
      </div>
    </div>
  );
}
