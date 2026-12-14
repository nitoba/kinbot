// (#306) Switching, making and deleting organizations, and keeping the app on the current one's bots and rooms.
import {
  forgetOrganization,
  keepOrganization,
  organizationsApi,
  readOrganizations,
  setOrganizationState,
  type OrgColor,
  type Organization,
} from "../lib/kinbot/organizations";
import { rescope } from "./context";
import { refreshBots } from "./botsSlice";
import { loadRooms } from "./roomsSlice";
import { openHome } from "./uiSlice";

/** Reads them and shows the current one's bots and rooms (at the start, and when the gateway says they changed). */
export async function loadOrganizations() {
  const moved = await readOrganizations();
  rescope();
  if (moved) openHome();
}

/**
 * Opens another organization. The sidebar stays where it is; the page shows its skeleton until that organization's bots and
 * rooms are read again, so nothing blinks blank.
 */
export async function switchOrganization(id: string) {
  setOrganizationState({ current: id, switching: true });
  rescope();
  openHome();
  try {
    await organizationsApi.switchTo(id);
    await Promise.all([readOrganizations(), refreshBots(), loadRooms()]);
    rescope();
  } finally {
    setOrganizationState({ switching: false });
  }
}

/** Makes one and lands in its Home, empty, with its first steps. */
export async function createOrganization(input: { name: string; color: OrgColor }): Promise<Organization> {
  const { organization } = await organizationsApi.create(input);
  keepOrganization(organization);
  await switchOrganization(organization.id);
  return organization;
}

export async function deleteOrganization(id: string) {
  const { current } = await organizationsApi.remove(id);
  forgetOrganization(id, current);
  rescope();
  openHome();
  await readOrganizations();
}
