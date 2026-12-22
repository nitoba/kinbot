/** Why a person's routine is paused: they are no longer in the bot's organization, or their role no longer has routines. */
export type PausedWhy = "left" | "no-permission";
/** Whose a routine is, when it isn't the server owner's (`GET /api/routine-authors`, by the routine's id). */
export type RoutineAuthorView = { name: string; paused: PausedWhy | null };
