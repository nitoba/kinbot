// The owner's account (issue #240): what /api/account answers, for the server and the app. The rules are in
// docs/internals.md, "The owner's account".

/** Who a request is. */
export type Person = {
  id: string;
  /** Empty while there is no account (the open install or the app password, which know no name). */
  name: string;
  email: string;
  /** A palette name or "#rrggbb" (shared/avatar-color.mts), or null. */
  color: string | null;
  /** `owner`: the install's first account. `person`: someone who came by an invite (their roles are per organization). */
  role: "owner" | "person";
};

/**
 * `none`: no account yet, and Kinbot opens as it did before accounts. `setup`: a new install nobody set up: only a
 * setup link gets in. `ready`: there is an account. `unreadable`: the accounts can't be read, so nothing opens.
 */
export type AccountStatus = "none" | "setup" | "ready" | "unreadable";

/** What the person has to do to get in. `sign-in`: e-mail and password (a new device). `password`: a known device. */
export type AccountNeeds = "setup" | "sign-in" | "password" | "code" | null;

/** GET /api/account: needs no sign-in. */
export type AccountState = {
  status: AccountStatus;
  signedIn: boolean;
  needs: AccountNeeds;
  /** Whose device this is, when it signed in before: enough to say hello, never the e-mail. */
  known: { name: string; color: string | null } | null;
  /** Only when signed in with an account. */
  person: Person | null;
  /** This request may create the account without a setup link (an install from before accounts, signed in). */
  canCreate: boolean;
  /** Creating it that way asks for today's app password. */
  appPassword: boolean;
  /** Plain http over the network: the password would travel in the open. */
  insecure: boolean;
  /** How long this device still waits after too many tries; 0 when it doesn't. */
  retryAfterMs: number;
};

export type AccountDevice = {
  id: string;
  /** This very device. */
  current: boolean;
  signedIn: boolean;
  browser: string | null;
  os: string | null;
  phone: boolean;
  /** The address it last came from. */
  address: string | null;
  createdAt: string;
  lastSeenAt: string;
};

/** GET /api/account/me */
export type AccountDetails = {
  person: Person;
  createdAt: string;
  passwordChangedAt: string;
  twoSteps: { on: boolean; backupCodesLeft: number };
  devices: AccountDevice[];
};

/** POST /api/account/two-steps: shown once. `uri` is what the QR code says; `secret` is the same key to type. */
export type TwoStepsSetup = { uri: string; secret: string; backupCodes: string[] };

/** `code` in every refusal of these routes; the app has the words. */
export type AccountErrorCode =
  | "wrong" // e-mail, password, app password or code: never says which
  | "wait" // too many tries; `retryAfterMs`
  | "bad-link" // a setup or password link that expired, was used or never was
  | "exists" // there is an account already
  | "not-set-up"
  | "no-account"
  | "signed-out"
  | "code-expired" // the sign-in waited too long for its code: start again
  | "name"
  | "email"
  | "password" // too short or too long
  | "color"
  | "two-steps-on"
  | "two-steps-off"
  | "account-unreadable"
  | "localhost-taken" // another program answers at the other address `localhost` means (#245)
  | "key-name" // an access key's name: empty or too long
  | "key-taken" // a key of that name exists
  | "key-room" // no such room for it
  | "keys-found" // there are access keys already: `keys` lists them, and the request says it again with their ids
  | "needs-account" // opening Kinbot to the internet needs one
  | "email-taken" // another account has that e-mail
  | "name-reserved" // the server owner's name, for anyone else
  | "forbidden"; // only the server's owner

export const MIN_ACCOUNT_PASSWORD = 8;
export const MAX_ACCOUNT_PASSWORD = 128;
export const MAX_ACCOUNT_NAME = 60;
