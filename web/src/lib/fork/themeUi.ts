// fork: whether the theme editor is open in Settings. The page makes its column wide while it is (issue #118).
import { create } from "zustand";

export const useThemeUi = create<{ editing: boolean }>(() => ({ editing: false }));
