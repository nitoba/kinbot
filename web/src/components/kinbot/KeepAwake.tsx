// (#299) "Keep the computer awake near routines", under the Routines list: this computer doesn't sleep in the 10 minutes before
// each routine's run, and only then (server/keep-awake.mts). It saves on change, with "Saved" in the row, as Settings does. The
// Health page's "Adjust" brings the person here (`focusKeepAwake`), and the card lights up for a moment.
import { useEffect, useRef, useState } from "react";
import { SunIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { saveKeepAwake, useRoutineChecks } from "../../lib/kinbot/routineChecks";
import { Switch } from "../ui";
import { Row, Rows, Tile } from "./finish";
import { FieldStatus } from "./SettingRows";
import { useFieldSave } from "./useFieldSave";

export function KeepAwakeCard() {
  const awake = useRoutineChecks((s) => s.awake);
  const focus = useRoutineChecks((s) => s.focusAwake);
  const field = useFieldSave();
  const [picked, setPicked] = useState<boolean | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [lit, setLit] = useState(false);
  // Opened from Health's "Adjust": scroll to it and light it once.
  const shown = !!awake?.supported;
  useEffect(() => {
    if (!shown || !focus) return;
    useRoutineChecks.setState({ focusAwake: false });
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    ref.current?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
    setLit(true);
    const timer = setTimeout(() => setLit(false), 2400);
    return () => clearTimeout(timer);
  }, [shown, focus]);
  // A gateway without it, or a computer that can't hold sleep off: no card.
  if (!awake || !awake.supported) return null;
  const on = picked ?? awake.on;
  return (
    <div ref={ref} data-lit={lit || undefined} className="kin-keep-awake pt-5">
      <Rows>
        <Row
          lead={
            <Tile tint={on ? "bot" : undefined}>
              <SunIcon size={18} />
            </Tile>
          }
          title={t("gate.awake.title")}
          detail={awake.on && awake.error ? t("gate.awake.refused") : t("gate.awake.detail")}
          detailTone={awake.on && awake.error ? "warn" : undefined}
          status={<FieldStatus field={field} />}
          end={
            <Switch
              checked={on}
              label={t("gate.awake.title")}
              onChange={(next) => {
                setPicked(next);
                void field.run(() => saveKeepAwake(next)).then(() => setPicked(null));
              }}
            />
          }
        />
      </Rows>
    </div>
  );
}
