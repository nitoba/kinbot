// "Only the server's owner turns this on" (the owner's decision, docs/internals.md "The gatekeeper"): a person, even an
// organization's admin or owner, only takes freedom from a bot: Full access, "Always allow" and automatic approval stay off
// for them, and the gateway answers 403 `server-owner-only` if they are asked anyway. The controls show it before it is asked.
import { t } from "../../i18n.ts";
import { usePerson } from "./personStore.ts";

/** The code the gateway answers with (gate.mts `MORE_ACCESS_REFUSED`). */
export const SERVER_OWNER_ONLY = "server-owner-only";

/** The one looking is a person, not the server's owner: what gives a bot more freedom is off for them. */
export const useServerOwnerOnly = () => usePerson((state) => state.person !== null);

/** The words under a control that is off for this reason. */
export const serverOwnerOnlyWords = () => t("people.serverOwnerOnly");

export const isServerOwnerOnly = (error: unknown) => (error as { code?: unknown } | null)?.code === SERVER_OWNER_ONLY;
