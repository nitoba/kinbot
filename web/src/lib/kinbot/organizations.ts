// The owner's organizations (#306, stage 1): the list, the current one, and where each bot and room is. The app shows only
// the current organization's bots and rooms; with one organization, everything is in it and nothing is filtered.
import { create } from "zustand";
import { inPersonMode } from "./people/mode.ts";
import { rereadSession, saidAs } from "./people/roleRequest.ts";
import { setRequestOrganization } from "./orgRequest.ts";

export const ORG_COLORS = ["teal", "amber", "violet", "pink", "sky", "red", "green", "slate"] as const;
export type OrgColor = (typeof ORG_COLORS)[number];
/** A logo the web lets through before sending (the gateway checks the bytes again). */
export const MAX_LOGO_BYTES = 2 * 1024 * 1024;
export const LOGO_TYPES = ["image/png", "image/jpeg", "image/svg+xml"];

export type Organization = {
  id: string;
  name: string;
  personal: boolean;
  renamed: boolean;
  createdAt: string;
  color: OrgColor;
  /** The logo's URL (it changes with the logo), or null: then the initial on the colour. */
  logo: string | null;
  bots: number;
  rooms: number;
};
export type Placement = { bots: Record<string, string>; rooms: Record<string, string> };
type Listed = { organizations: Organization[]; current: string | null; placement?: Placement };

type OrgState = {
  /** Null until the gateway answered (or on one from before organizations: then nothing is filtered). */
  list: Organization[] | null;
  current: string | null;
  placement: Placement;
  /** Switching: the sidebar stays, the page shows its skeleton until the new organization's bots are in. */
  switching: boolean;
  /** The organization this tab was in was deleted elsewhere: said once, in a corner. */
  deletedNotice: string | null;
  /** The "New organization" dialog is open (one for the whole app). */
  creating: boolean;
};

export const useOrganizations = create<OrgState>(() => ({
  list: null,
  current: null,
  placement: { bots: {}, rooms: {} },
  switching: false,
  deletedNotice: null,
  creating: false,
}));
const set = useOrganizations.setState;
const get = useOrganizations.getState;

/** The first organization: where a bot or room without a row is shown. */
export const firstOrganization = (list: Organization[] | null = get().list) =>
  list?.find((org) => org.personal) ?? list?.[0] ?? null;

export const currentOrganization = (): Organization | null => {
  const { list, current } = get();
  return list?.find((org) => org.id === current) ?? null;
};

export function useCurrentOrganization() {
  return useOrganizations((s) => s.list?.find((org) => org.id === s.current) ?? null);
}

/** Whether there is more than one: only then does anything get filtered or say where it is. */
export const manyOrganizations = (list: Organization[] | null = get().list) => (list?.length ?? 0) > 1;

type Where = Pick<OrgState, "list" | "placement" | "current">;
/** Where a bot is. One the list doesn't place yet was just made: the gateway puts a new bot in the current organization. */
export function botOrganization(slug: string, state: Where = get()) {
  return state.placement.bots[slug] ?? state.current ?? firstOrganization(state.list)?.id ?? null;
}
export function roomOrganization(room: { id: string; parentId?: string | null }, state: Where = get()) {
  return (
    state.placement.rooms[room.id] ??
    (room.parentId ? state.placement.rooms[room.parentId] : undefined) ??
    state.current ??
    firstOrganization(state.list)?.id ??
    null
  );
}

/** The current organization's part of a record keyed by bot slug or room id; the same object when nothing is filtered. */
export function scopedBots<T extends { slug: string }>(all: Record<string, T>): Record<string, T> {
  const state = get();
  if (!manyOrganizations(state.list) || !state.current) return all;
  return Object.fromEntries(
    Object.entries(all).filter(([, bot]) => botOrganization(bot.slug, state) === state.current),
  );
}
export function scopedRooms<T extends { id: string; parentId?: string | null }>(
  all: Record<string, T>,
): Record<string, T> {
  const state = get();
  if (!manyOrganizations(state.list) || !state.current) return all;
  return Object.fromEntries(Object.entries(all).filter(([, room]) => roomOrganization(room, state) === state.current));
}

// ---------- the gateway ----------
/** A refusal in the reader's words when it is somebody whose role changes the organization, else as the gateway said it. */
function refusal(status: number, body: { error?: string; code?: string }): Error {
  if (inPersonMode()) return saidAs({ status, code: body.code });
  return Object.assign(new Error(body.error ?? `HTTP ${status}`), { status });
}
async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    cache: "no-store",
    ...init,
    headers: typeof init.body === "string" ? { "content-type": "application/json", ...init.headers } : init.headers,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw refusal(response.status, body);
  return body as T;
}

/** Where an organization's name, colour and logo are changed: the server owner's route, or the one a role with Settings has. */
const lookOf = (id: string) => `/api/organizations/${id}${inPersonMode() ? "/look" : ""}`;
/** The organization as it is now. A person is answered only that it was done: what they have, with the change in it. */
function restyled(id: string, organization: Organization | undefined, patch: Partial<Organization>) {
  const known = organization ?? useOrganizations.getState().list?.find((org) => org.id === id);
  if (!known) throw refusal(404, {});
  // Their session is where a person's organizations come from: the logo as the gateway kept it is there.
  if (!organization) void rereadSession();
  return { organization: organization ?? { ...known, ...patch } };
}

export const organizationsApi = {
  list: () => call<Listed>("/api/organizations"),
  create: (input: { name: string; color: OrgColor }) =>
    call<{ organization: Organization }>("/api/organizations", { method: "POST", body: JSON.stringify(input) }),
  update: (id: string, patch: { name?: string; color?: OrgColor }) =>
    call<Partial<{ organization: Organization }>>(lookOf(id), { method: "PATCH", body: JSON.stringify(patch) }).then(
      ({ organization }) => restyled(id, organization, patch),
    ),
  switchTo: (id: string) =>
    call<{ current: string }>("/api/organizations/current", { method: "PUT", body: JSON.stringify({ id }) }),
  remove: (id: string) =>
    call<{ deleted: string; current: string | null }>(`/api/organizations/${id}`, { method: "DELETE" }),
  removeLogo: (id: string) =>
    call<Partial<{ organization: Organization }>>(`${lookOf(id)}/logo`, { method: "DELETE" }).then(({ organization }) =>
      restyled(id, organization, { logo: null }),
    ),
};

/** Sends a logo with its progress (fetch can't report an upload's). */
export function uploadLogo(id: string, file: File, onProgress: (percent: number) => void): Promise<Organization> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", `${lookOf(id)}/logo`);
    request.setRequestHeader("content-type", file.type);
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    });
    request.addEventListener("load", () => {
      let body: { organization?: Organization; error?: string; code?: string } = {};
      try {
        body = JSON.parse(request.responseText);
      } catch {
        /* an answer without a body */
      }
      const done = request.status >= 200 && request.status < 300;
      if (done && (body.organization || inPersonMode())) resolve(restyled(id, body.organization, {}).organization);
      else reject(refusal(request.status, body));
    });
    request.addEventListener("error", () => reject(new Error("network")));
    request.send(file);
  });
}

/** (#306) This tab's organization, kept across a reload of the tab and never shared with another tab. */
const TAB_KEY = "kinbot.organization";
function tabOrganization(): string | null {
  try {
    return sessionStorage.getItem(TAB_KEY);
  } catch {
    return null;
  }
}
export function keepTabOrganization(id: string | null) {
  // The gatekeeper lets a person in only for the organization a request names, also when it is the only one.
  setRequestOrganization(inPersonMode() || manyOrganizations(get().list) ? id : null);
  try {
    if (id) sessionStorage.setItem(TAB_KEY, id);
    else sessionStorage.removeItem(TAB_KEY);
  } catch {
    /* private mode: the tab keeps it in memory */
  }
}

/**
 * Reads the organizations again. The current one is this tab's: the one it is in, else the one it was in before a reload;
 * a new tab starts in the gateway's (the last one chosen anywhere). Choosing one in another tab or device changes nothing
 * here. When the one this tab was in is gone (deleted elsewhere), the tab is back in the first: said once. Returns whether
 * that happened, the only time the tab moves.
 */
export async function readOrganizations(): Promise<boolean> {
  const listed = await organizationsApi.list().catch(() => null);
  if (!listed || !Array.isArray(listed.organizations)) return false;
  const before = get();
  const exists = (id: string | null): id is string => !!id && listed.organizations.some((org) => org.id === id);
  const was = before.list?.find((org) => org.id === before.current);
  const gone = !!was && !exists(was.id);
  const mine = before.current ?? tabOrganization();
  const current = exists(mine)
    ? mine
    : !gone && exists(listed.current)
      ? listed.current
      : (firstOrganization(listed.organizations)?.id ?? null);
  set({
    list: listed.organizations,
    current,
    placement: listed.placement ?? { bots: {}, rooms: {} },
    ...(gone ? { deletedNotice: was.name } : {}),
  });
  keepTabOrganization(current);
  return gone;
}

/**
 * Before this tab makes a bot or a room: the gateway makes it in its current organization, which another tab may have
 * changed. With one organization there is nothing to say.
 */
export async function claimTabOrganization() {
  const { list, current } = get();
  if (manyOrganizations(list) && current) await organizationsApi.switchTo(current);
}

/** Puts an organization in the list as the gateway answered it (made, renamed, recoloured, a new logo). */
export function keepOrganization(organization: Organization) {
  set((s) => {
    const list = s.list ?? [];
    const known = list.find((org) => org.id === organization.id);
    const next = { ...known, ...organization, bots: known?.bots ?? 0, rooms: known?.rooms ?? 0 };
    return { list: known ? list.map((org) => (org.id === organization.id ? next : org)) : [...list, next] };
  });
}

/** Takes one out of the list here first, so this tab doesn't tell itself it was deleted elsewhere; it is back in the first. */
export function forgetOrganization(id: string) {
  set((s) => {
    const list = s.list?.filter((org) => org.id !== id) ?? null;
    return { list, current: s.current === id ? (firstOrganization(list)?.id ?? null) : s.current };
  });
  keepTabOrganization(get().current);
}

export const setOrganizationState = set;

/** A name's initial, for the mark of an organization without a logo. */
export function initial(name: string) {
  return ([...name.trim()][0] ?? "?").toLocaleUpperCase();
}
