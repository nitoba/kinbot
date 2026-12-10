// What the page knows about the owner's account (issue #240): the gateway's word on it (`state`, from GET /api/account, which
// needs no sign-in), the details of a signed-in one (`details`), and whether the session ended while the app was open (`ended`).
// "Ended" puts the sign-in over the app and leaves the app mounted under it, so a half-written message is still there.
import { create } from "zustand";
import type { AccountDetails, AccountState } from "../../../../../shared/account.mts";
import type { BadgeColor } from "./accountModel.ts";
import { AccountError, accountApi, type AccountFailure } from "./accountApi.ts";

type Store = {
  state: AccountState | null;
  /** Why the last read of the state failed: no connection, or an account the gateway can't read. */
  failure: AccountFailure | null;
  details: AccountDetails | null;
  /** The session ended while the app was open: the sign-in is over it. */
  ended: boolean;
  /** What was typed at the door, never a password: choosing the language draws the page again from the start. */
  draft: DoorDraft;
};
export type DoorDraft = { name: string; email: string; color: BadgeColor };
const blank = (): Store => ({
  state: null,
  failure: null,
  details: null,
  ended: false,
  draft: { name: "", email: "", color: "green" },
});

export const useAccount = create<Store>(blank);

let reading: Promise<AccountState | null> | null = null;

/** Asks the gateway where the account stands. Never throws; `failure` says why there is no answer. */
export function refreshAccountState(): Promise<AccountState | null> {
  if (reading) return reading;
  reading = accountApi
    .state()
    .then((state) => {
      useAccount.setState({ state, failure: null });
      return state;
    })
    .catch((error: unknown) => {
      useAccount.setState({ failure: error instanceof AccountError ? error.code : "unknown" });
      return null;
    })
    .finally(() => {
      reading = null;
    });
  return reading;
}

/** The signed-in account's details (devices, two steps). Throws what the gateway refused. */
export async function loadDetails(): Promise<AccountDetails> {
  const details = await accountApi.me();
  useAccount.setState({ details });
  return details;
}

export const keepDraft = (draft: Partial<DoorDraft>) =>
  useAccount.setState((store) => ({ draft: { ...store.draft, ...draft } }));

export const setDetails = (details: AccountDetails) => useAccount.setState({ details });

/** The e-mail the sign-in over the app names: the last one the app saw for the person. */
export const knownEmail = (): string | null => {
  const { details, state } = useAccount.getState();
  return details?.person.email || state?.person?.email || null;
};

export const markEnded = () => {
  if (!useAccount.getState().ended) useAccount.setState({ ended: true });
};
export const clearEnded = () => useAccount.setState({ ended: false });

export function resetAccountForTest() {
  reading = null;
  useAccount.setState(blank());
}
