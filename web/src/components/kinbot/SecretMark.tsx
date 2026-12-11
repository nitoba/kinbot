// (#67) a masked secret in the chat and the audit (board "24 · Access · A secret in the chat · masked"). The gateway swapped the
// value for a mark; this draws it as dots with an eye. Show asks the gateway for the value (the owner's own request), cross-fades to it,
// and hides it again after REVEAL_MS (160 ms fade; reduced motion is a swap). The value lives in this component's state only: it is
// dropped when the time is up, when the page unmounts, and never written to a store, the URL or the storage.
import { EyeIcon, EyeOffIcon } from "../../icons";
import { createContext, memo, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { REVEAL_MS, revealSecret, splitSecretMarks, type RevealState } from "../../lib/kinbot/secrets";
import { t } from "../../lib/i18n";

const FADE_MS = 160;
const FAILED_MS = 3_000;

/** False where a secret is never shown, not even to the owner on a click (a helper's panel): the dots have no eye. */
export const SecretsCanShow = createContext(true);

export const SecretMark = memo(function SecretMark({
  id,
  interactive: wanted = true,
}: {
  id: string;
  interactive?: boolean;
}) {
  const interactive = useContext(SecretsCanShow) && wanted;
  const [state, setState] = useState<RevealState>({ kind: "hidden" });
  const [leaving, setLeaving] = useState(false);
  const timers = useRef<number[]>([]);
  const live = useRef(true);
  const clear = useCallback(() => {
    for (const timer of timers.current) window.clearTimeout(timer);
    timers.current = [];
  }, []);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      clear();
    };
  }, [clear]);
  const hide = () => {
    clear();
    setLeaving(true);
    timers.current.push(
      window.setTimeout(() => {
        setState({ kind: "hidden" });
        setLeaving(false);
      }, FADE_MS),
    );
  };
  const show = () => {
    if (state.kind === "asking") return;
    if (state.kind === "shown") return hide();
    setState({ kind: "asking" });
    revealSecret(id).then(
      ({ value, ttlMs }) => {
        if (!live.current) return;
        clear();
        setLeaving(false);
        setState({ kind: "shown", value });
        timers.current.push(window.setTimeout(hide, Math.min(ttlMs, REVEAL_MS)));
      },
      (error: unknown) => {
        if (!live.current) return;
        setState({ kind: "failed", message: error instanceof Error ? error.message : t("secretMark.failed") });
        timers.current.push(window.setTimeout(() => live.current && setState({ kind: "hidden" }), FAILED_MS));
      },
    );
  };
  const shown = state.kind === "shown";
  return (
    <span
      className="kin-secret"
      data-state={shown ? (leaving ? "leaving" : "shown") : state.kind}
      data-testid="secret-mark"
    >
      <span className="kin-secret-dots" aria-hidden={shown} aria-label={shown ? undefined : t("secretMark.hidden")}>
        ••••••••
      </span>
      {shown && (
        <span className="kin-secret-value" data-testid="secret-value">
          {state.value}
        </span>
      )}
      {interactive && (
        <button
          type="button"
          className="kin-secret-eye"
          onClick={show}
          disabled={state.kind === "asking"}
          aria-label={shown ? t("secretMark.hide") : t("secretMark.showFor", { seconds: REVEAL_MS / 1000 })}
          title={state.kind === "failed" ? state.message : shown ? t("words.hide") : t("secretMark.show10")}
        >
          {shown ? <EyeOffIcon size={12} aria-hidden="true" /> : <EyeIcon size={12} aria-hidden="true" />}
        </button>
      )}
      {state.kind === "failed" && (
        <span role="status" className="kin-secret-note">
          {state.message}
        </span>
      )}
    </span>
  );
});

/** `text` with each mark drawn as a `SecretMark`. A text with no mark comes back as it is. */
export function MaskedText({ text, interactive = true }: { text: string; interactive?: boolean }): ReactNode {
  const parts = splitSecretMarks(text);
  if (parts.length === 1 && "text" in parts[0]!) return text;
  return (
    <>
      {parts.map((part, index) =>
        "secret" in part ? (
          <SecretMark key={`${index}:${part.secret}`} id={part.secret} interactive={interactive} />
        ) : (
          part.text
        ),
      )}
    </>
  );
}
