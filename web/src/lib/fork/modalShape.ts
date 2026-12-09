// fork: what a Threebot modal becomes on a phone. Most are a bottom sheet that is as tall as its content (docs/design:
// frame "07 · Modal · On mobile (sheet)"). A few are whole pages with their own header, a pinned search or a long
// list that fills the screen: they keep Threebot's full-height phone layout. The shell tells them apart by the
// class the caller gave the panel, so no caller has to change.

/** The panel classes of modals that fill the phone screen. */
export const PAGE_MODALS = [
  "connect-apps-sheet",
  "settings-modal",
  "vault-sheet",
  "avatar-editor-sheet",
  "edit-bot-sheet",
  "workspace-page-sheet",
  "mermaid-preview",
  "search-dialog",
  "instructions-editor",
  "skills-page", // fork (#120): the skills store is a whole page on a phone
] as const;

/** "sheet" on a phone is a bottom sheet; "page" stays full height. Desktop shows both as a centered dialog. */
export function modalShape(className?: string): "sheet" | "page" {
  const classes = (className ?? "").split(/\s+/);
  return PAGE_MODALS.some((name) => classes.includes(name)) ? "page" : "sheet";
}
