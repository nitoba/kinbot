// Imported first by main.tsx, so the move runs before any module reads what it moves.
import { migrateLegacyStorage } from "./legacyStorage";

migrateLegacyStorage();
