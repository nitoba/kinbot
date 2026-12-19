// What only the server's owner's page starts (push, presence): it waits for the gateway to say this page is the owner. A copy
// opened before it answered isn't enough (the browser may be someone else's now), and a person's app never starts them, since
// those are routes of the owner's.
import { useApp } from "../../../store";
import { inPersonMode } from "./mode";

type AppState = ReturnType<typeof useApp.getState>;
const ready = (state: AppState) => state.auth === "ready" && state.ownerConfirmed && !inPersonMode();

/** Runs `job` once, when the gateway has said this page is the server's owner. */
export function whenSignedInAsOwner(job: () => void) {
  if (ready(useApp.getState())) return job();
  const stop = useApp.subscribe((state) => {
    if (!ready(state)) return;
    stop();
    job();
  });
}
