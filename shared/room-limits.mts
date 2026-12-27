/** How far a room's rounds, replies and waits (in minutes) can be set. */
export const ROOM_LIMITS = {
  maxWaves: [1, 20],
  maxReplies: [1, 50],
  memberTimeoutMin: [1, 180],
  turnDeadlineMin: [1, 720],
} as const;
