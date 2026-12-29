import { setTimeout as sleep } from 'node:timers/promises'

// Gives the first value that `read` finds, or undefined when the time is over.
export async function readUntil<T>(timeoutMs: number, everyMs: number, read: () => Promise<T | undefined>): Promise<T | undefined> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (value !== undefined) return value
    if (Date.now() >= end) return undefined
    await sleep(everyMs)
  }
}
