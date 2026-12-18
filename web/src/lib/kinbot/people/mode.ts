// Whether this page runs as a person (someone invited) and not as the server's owner. A person's app never talks to T3 or to a
// route that is the owner's (the gatekeeper answers those with "not found"), so the code that would, asks here first. The
// answer is known from the session; a device that was a person's last time keeps it, so the very first request is right.
const KEY = "kinbot.person";

function remembered(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

let on = remembered();

/** This page runs as a person. */
export const inPersonMode = () => on;

export function setPersonMode(next: boolean) {
  on = next;
  try {
    if (next) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    /* the page still knows for this visit */
  }
}
