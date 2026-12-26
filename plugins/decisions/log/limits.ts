// The time limits of the command. A digest holds its epic for longer than all its parts take.

export const LIMIT_MS = Number(process.env.DECISIONS_LOG_TIMEOUT_MS) || 25_000
export const BUILD_LIMIT_MS = 5 * LIMIT_MS
export const PUBLISH_LIMIT_MS = 12 * LIMIT_MS
export const HOLD_MS = 2 * (BUILD_LIMIT_MS + PUBLISH_LIMIT_MS + LIMIT_MS)
