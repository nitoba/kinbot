// (#306) Switching, making and deleting organizations, and keeping the app on the current one's bots and rooms. The current
// organization is this tab's (lib/kinbot/organizations.ts): another tab or device choosing one never moves this one.
import { t } from "../lib/i18n.ts";
import {
  forgetOrganization,
  keepOrganization,
  keepTabOrganization,
  organizationsApi,
  readOrganizations,
  setOrganizationState,
  useOrganizations,
  type OrgColor,
  type Organization,
} from "../lib/kinbot/organizations";
import { rescope } from "./context";
import { refreshBots } from "./botsSlice";
import { loadRooms } from "./roomsSlice";
import { loadVault } from "./authSlice";
import { openHome, toast } from "./uiSlice";

/**
 * Reads them and shows the current one's bots and rooms (at the start, and when the gateway says they changed). The page
 * stays where it is: a reload in a chat, a room or Settings, or a notification's link, lands where it pointed. Only when
 * this tab's organization was deleted elsewhere does it go to the first one's Home.
 */
export async function loadOrganizations() {
  const moved = await readOrganizations();
  rescope();
  if (moved) openHome();
}

/** Shows an organization in this tab, and keeps it for a reload of the tab. */
function show(current: string | null, switching: boolean) {
  setOrganizationState({ current, switching });
  keepTabOrganization(current);
  rescope();
}

/**
 * Opens another organization in this tab. The sidebar stays where it is; the page shows its skeleton until that
 * organization's bots and rooms are read again, so nothing blinks blank. The gateway keeps it as the one a new tab opens
 * in; when it can't (offline, or deleted meanwhile), the tab goes back to where it was and says so.
 */
export async function switchOrganization(id: string): Promise<boolean> {
  const previous = useOrganizations.getState().current;
  show(id, true);
  openHome();
  try {
    await organizationsApi.switchTo(id);
  } catch {
    // Only if nothing else was chosen since.
    if (useOrganizations.getState().current === id) {
      show(previous, false);
      toast(t("org.switchFailed"));
    }
    void readOrganizations().then(rescope);
    return false;
  }
  try {
    await Promise.all([readOrganizations(), refreshBots(), loadRooms(), loadVault()]); // the vault is one organization's too
  } catch {
    /* the lists stay as they were; the next event reads them again */
  } finally {
    rescope();
    if (useOrganizations.getState().current === id) setOrganizationState({ switching: false });
  }
  return true;
}

/** Makes one and lands in its Home, empty, with its first steps. */
export async function createOrganization(input: { name: string; color: OrgColor }): Promise<Organization> {
  const { organization } = await organizationsApi.create(input);
  keepOrganization(organization);
  await switchOrganization(organization.id);
  return organization;
}

/** Deletes one (the one in view): this tab is back in the first organization. */
export async function deleteOrganization(id: string) {
  await organizationsApi.remove(id);
  forgetOrganization(id);
  rescope();
  openHome();
  await readOrganizations();
  rescope();
}
