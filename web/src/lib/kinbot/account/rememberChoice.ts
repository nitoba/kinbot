// "Stay signed in on this device", as it was last answered here. The sign-in's box starts from it, and the sign-in that comes
// back over the app (a session that ended) and the one after a new password follow it instead of asking again.
const KEY = "kinbot.account.remember";

export const rememberedChoice = (): boolean => {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
};

export const keepChoice = (on: boolean) => {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* it only means the box starts checked again */
  }
};
